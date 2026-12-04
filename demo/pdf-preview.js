// PDF.js 6 owns the worker/network lifecycle on PDFDocumentLoadingTask.
// PDFDocumentProxy no longer has destroy(). Keep the old document usable if
// loading the replacement fails, and stop its render before releasing it.
export async function cancelPdfRender(task) {
  if (!task) return;
  task.cancel();
  try { await task.promise; }
  catch (error) { if (error?.name !== 'RenderingCancelledException') throw error; }
}

export async function replacePdfDocument(getDocument, options, previous, beforeSwap = async () => {}) {
  const task = getDocument(options);
  try {
    const document = await task.promise;
    await beforeSwap();
    if (previous) await previous.loadingTask.destroy();
    return document;
  } catch (error) {
    try { await task.destroy(); } catch { /* Keep the original load/swap error. */ }
    throw error;
  }
}
