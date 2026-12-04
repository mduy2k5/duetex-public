import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const base = 'https://texlyre.org/core/busytex/';
const directory = new URL('../vendor/busytex/', import.meta.url);
await mkdir(directory, { recursive: true });
let pinned;
try { pinned = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const files = {};
for (const name of ['busytex.wasm', 'texlive-basic.data']) {
  const response = await fetch(base + name, { signal: AbortSignal.timeout(240000) });
  if (!response.ok) throw Error(`${name}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (pinned?.files[name] && pinned.files[name].sha256 !== digest) throw Error(`${name}: upstream changed; expected ${pinned.files[name].sha256}, got ${digest}. Review the engine release before upgrading.`);
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 16 * 1024 * 1024) {
    const data = bytes.subarray(offset, offset + 16 * 1024 * 1024);
    const part = `${name}.${String(chunks.length).padStart(3, '0')}.part`;
    await writeFile(new URL(part, directory), data);
    chunks.push({ path: part, size: data.length, sha256: createHash('sha256').update(data).digest('hex') });
  }
  files[name] = { size: bytes.length, sha256: digest, chunks };
  console.log(`${name}: ${bytes.length} bytes, ${chunks.length} chunks`);
}
const scripts = {};
for (const name of ['busytex.js', 'busytex_pipeline.js', 'busytex_biber.js', 'texlive-basic.js']) {
  const data = await readFile(new URL(name, directory));
  scripts[name] = createHash('sha256').update(data).digest('hex');
}
await writeFile(new URL('manifest.json', directory), JSON.stringify({ version: 'duetex-engine-2026-12-04-v1', source: base, files, scripts }, null, 2));
