import { build } from 'esbuild';
import { mkdir, cp, readFile, writeFile, rm, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';
import { versionedAssetName } from '../demo/asset-version.js';
const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const dist = path.resolve(root, 'dist');
const engineDir = path.join(root, 'vendor/busytex');
const engineManifest = JSON.parse(await readFile(path.join(engineDir, 'manifest.json'), 'utf8'));
for (const [name, file] of Object.entries(engineManifest.files)) {
  const fullHash = createHash('sha256'); let size = 0;
  for (const chunk of file.chunks) {
    const bytes = await readFile(path.join(engineDir, chunk.path));
    if (bytes.length !== chunk.size || createHash('sha256').update(bytes).digest('hex') !== chunk.sha256) throw Error(`Invalid engine chunk: ${chunk.path}`);
    fullHash.update(bytes); size += bytes.length;
  }
  if (size !== file.size || fullHash.digest('hex') !== file.sha256) throw Error(`Invalid reconstructed engine: ${name}`);
}
for (const [name, hash] of Object.entries(engineManifest.scripts)) if (createHash('sha256').update(await readFile(path.join(engineDir, name))).digest('hex') !== hash) throw Error(`Invalid engine glue: ${name}`);
if (path.dirname(dist) !== root || path.basename(dist) !== 'dist') throw Error('Unsafe output directory.');
await rm(dist, { recursive: true, force: true });
await mkdir(path.join(dist, 'engine'), { recursive: true });
const versionHash = createHash('sha256');
for (const name of (await readdir(path.join(root, 'demo'))).sort()) versionHash.update(name).update((await readFile(path.join(root, 'demo', name), 'utf8')).replaceAll('\r\n', '\n'));
for (const name of ['package-lock.json', 'scripts/build-demo.mjs', 'vendor/busytex/manifest.json']) versionHash.update(name).update((await readFile(path.join(root, name), 'utf8')).replaceAll('\r\n', '\n'));
const version = versionHash.digest('hex').slice(0, 12);
await build({ entryPoints: [path.join(root, 'demo/app.js')], outfile: path.join(dist, 'app.js'), bundle: true, format: 'esm', target: ['chrome120', 'firefox122', 'safari17'], minify: true, sourcemap: false, legalComments: 'linked', define: { __APP_VERSION__: JSON.stringify(version) } });
for (const name of ['index.html', 'styles.css', 'compile-worker.js']) await cp(path.join(root, 'demo', name), path.join(dist, name));
await cp(path.join(root, 'vendor/busytex'), path.join(dist, 'engine'), { recursive: true });
await cp(path.join(root, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs'), path.join(dist, 'pdf.worker.mjs'));
await cp(path.join(root, 'node_modules/pdfjs-dist/standard_fonts'), path.join(dist, 'pdf-fonts'), { recursive: true });
await cp(path.join(root, 'node_modules/pdfjs-dist/wasm'), path.join(dist, 'pdf-wasm'), { recursive: true });
for (const name of ['app.js', 'styles.css', 'compile-worker.js', 'pdf.worker.mjs']) await cp(path.join(dist, name), path.join(dist, versionedAssetName(name, version)));
let html = await readFile(path.join(dist, 'index.html'), 'utf8');
for (const name of ['app.js', 'styles.css']) html = html.replaceAll(`./${name}`, `./${versionedAssetName(name, version)}`);
html = html.replaceAll('__APP_VERSION__', version);
await writeFile(path.join(dist, 'index.html'), html);
await writeFile(path.join(dist, 'latest.html'), html);
await writeFile(path.join(dist, 'version.json'), JSON.stringify({ version }));
await writeFile(path.join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="10" fill="#193a32"/><text x="8" y="29" fill="#cfebcd" font-family="Georgia" font-size="29">D</text></svg>');
await writeFile(path.join(dist, '.nojekyll'), '');
const buildHash = createHash('sha256');
for (const name of ['app.js', 'index.html', 'styles.css', 'compile-worker.js', 'engine/manifest.json']) buildHash.update(await readFile(path.join(dist, name)));
buildHash.update(await readFile(path.join(root, 'demo/sw.js')));
const hash = buildHash.digest('hex').slice(0, 12);
await writeFile(path.join(dist, 'sw.js'), (await readFile(path.join(root, 'demo/sw.js'), 'utf8')).replaceAll('__BUILD_ID__', hash).replaceAll('__APP_VERSION__', version));
const source = {};
for (const folder of ['demo', 'scripts', 'tests']) {
  for (const name of await readdir(path.join(root, folder))) {
    if (folder === 'scripts' && !['build-demo.mjs', 'prepare-demo-engine.mjs', 'serve-demo.mjs'].includes(name)) continue;
    const file = path.join(root, folder, name); if ((await stat(file)).isFile()) source[`${folder}/${name}`] = new Uint8Array(await readFile(file));
  }
}
for (const name of ['package.json', 'package-lock.json', 'BROWSER_DEMO.md', 'README.md']) source[name] = new Uint8Array(await readFile(path.join(root, name)));
source['.github/workflows/pages.yml'] = new Uint8Array(await readFile(path.join(root, '.github/workflows/pages.yml')));
for (const name of ['busytex.js', 'busytex_pipeline.js', 'busytex_biber.js', 'texlive-basic.js', 'manifest.json', 'LICENSE', 'SOURCE_README.md']) source[`vendor/busytex/${name}`] = new Uint8Array(await readFile(path.join(root, 'vendor/busytex', name)));
source['LICENSE'] = new Uint8Array(await readFile(path.join(root, 'vendor/busytex/LICENSE')));
await writeFile(path.join(dist, 'source.zip'), zipSync(source, { level: 6 }));
let total = 0; let max = 0; let count = 0;
async function inspect(dir) { for (const entry of await readdir(dir, { withFileTypes: true })) { const p = path.join(dir, entry.name); if (entry.isDirectory()) await inspect(p); else { const size = (await stat(p)).size; total += size; max = Math.max(max, size); count++; if (size > 25 * 1024 * 1024) throw Error(`Asset exceeds 25 MiB: ${p}`); } } }
await inspect(dist);
console.log(JSON.stringify({ build: hash, version, files: count, bytes: total, maxAssetBytes: max }));
