import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubProject } from '../demo/github-sync.js';
const config = { owner: 'writer', repo: 'private', branch: 'main', folder: 'reports/thesis' };
const token = 'fake-session-token';

test('browser-style fetch receives the global receiver instead of the client instance', async () => {
  let requests = 0;
  function browserFetch(url, options) {
    if (this !== globalThis) throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
    requests++;
    assert.equal(new URL(url).origin, 'https://api.github.com');
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    return Promise.resolve(Response.json({ private: true }));
  }
  const client = new GitHubProject(config, token, browserFetch);
  await client.assertPrivate(); assert.equal(requests, 1); client.close();
});
test('connection works without AbortSignal.any and AbortSignal.timeout', async () => {
  const any = AbortSignal.any, timeout = AbortSignal.timeout;
  try {
    AbortSignal.any = undefined; AbortSignal.timeout = undefined;
    const client = new GitHubProject(config, token, async (_, options) => { assert.ok(options.signal instanceof AbortSignal); return Response.json({ private: true }); });
    await client.assertPrivate(); client.close();
  } finally { AbortSignal.any = any; AbortSignal.timeout = timeout; }
});
test('invalid token keeps HTTP status and never echoes response contents', async () => {
  const client = new GitHubProject(config, token, async () => Response.json({ message: token }, { status: 401 }));
  await assert.rejects(client.assertPrivate(), error => error.message.includes('HTTP 401') && !error.message.includes(token)); client.close();
});
test('network failure does not leak the raw error or request token', async () => {
  const client = new GitHubProject(config, token, async () => { throw new TypeError(`Network error containing ${token}`); });
  await assert.rejects(client.assertPrivate(), error => /Mất kết nối/.test(error.message) && !error.message.includes(token)); client.close();
});
test('disconnect aborts a pending request and reports the closed session', async () => {
  const client = new GitHubProject(config, token, (_, options) => new Promise((_, reject) => { options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }); }));
  const request = client.assertPrivate(); client.close();
  await assert.rejects(request, /Phiên kết nối GitHub đã đóng/);
});
