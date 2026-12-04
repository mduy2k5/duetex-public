/* BusyTeX pipeline is vendored from TeXlyre (AGPL-3.0); see engine/LICENSE. */
const engineAsset = name => new URL('engine/' + name, self.location.href).href;
importScripts(engineAsset('busytex_pipeline.js'));
let pipeline = null;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      pipeline = new BusytexPipeline(
        engineAsset('busytex.js'), engineAsset('busytex.wasm'),
        [engineAsset('texlive-basic.js')], [engineAsset('texlive-basic.js')], [],
        text => self.postMessage({ type: 'log', text: String(text) }),
        versions => self.postMessage({ type: 'versions', versions }),
        true, BusytexPipeline.ScriptLoaderWorker,
      );
      await Promise.all([pipeline.Module, pipeline.on_initialized_promise]);
      self.postMessage({ type: 'ready' });
    } else if (data.type === 'compile' && pipeline) {
      const start = performance.now();
      const driver = data.engine === 'pdflatex' ? 'pdftex_bibtex8' : data.engine === 'lualatex' ? 'luahbtex_bibtex8' : 'xetex_bibtex8_dvipdfmx';
      const result = await pipeline.compile(data.files.map(f => ({ path: f.path, contents: new Uint8Array(f.bytes) })), data.main, null, false, null, true, 'info', driver, [engineAsset('texlive-basic.js')], 'https://texlive2026.texlyre.org', false);
      const pdf = result.pdf ? new Uint8Array(result.pdf).slice() : null;
      const synctex = result.synctex ? new Uint8Array(result.synctex).slice() : null;
      self.postMessage({ type: 'result', id: data.id, success: result.exit_code === 0 && !!pdf?.length, pdf, synctex, sourceRoot: pipeline.project_dir, log: result.log, exitCode: result.exit_code, duration: performance.now() - start }, [pdf?.buffer, synctex?.buffer].filter(Boolean));
    }
  } catch (error) {
    self.postMessage({ type: 'exception', id: data.id, message: String(error?.message || error) });
  }
};
