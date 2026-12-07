export function bindPaneResizer(workspace, handle, codePane, pdfPane) {
  const desktop = window.matchMedia('(min-width: 851px)');
  let ratio = null, pointer = null;
  function bounds() {
    const left = codePane.getBoundingClientRect().left;
    const width = pdfPane.getBoundingClientRect().right - left - handle.getBoundingClientRect().width;
    const min = Math.min(240, width / 2);
    return { left, width, min, max: Math.max(min, width - 320) };
  }
  function resize(pixels) {
    const { width, min, max } = bounds();
    if (!desktop.matches || width <= 0) return;
    ratio = Math.max(min, Math.min(max, pixels)) / width;
    workspace.style.setProperty('--editor-fr', `${ratio}fr`);
    workspace.style.setProperty('--preview-fr', `${1 - ratio}fr`);
    const percent = Math.round(ratio * 100);
    handle.setAttribute('aria-valuemin', String(Math.round(min / width * 100)));
    handle.setAttribute('aria-valuemax', String(Math.round(max / width * 100)));
    handle.setAttribute('aria-valuenow', String(percent));
    handle.setAttribute('aria-valuetext', `TeX ${percent}% · PDF ${100 - percent}%`);
  }
  function stop() {
    const captured = pointer; pointer = null;
    workspace.classList.remove('resizing-panes');
    if (captured !== null && handle.hasPointerCapture(captured)) handle.releasePointerCapture(captured);
  }
  function refresh() {
    if (!desktop.matches) { stop(); return; }
    const { width } = bounds();
    resize(ratio === null ? codePane.getBoundingClientRect().width : ratio * width);
  }
  handle.addEventListener('pointerdown', event => {
    if (!desktop.matches || event.button !== 0 || event.isPrimary === false) return;
    event.preventDefault();
    handle.focus();
    handle.setPointerCapture(event.pointerId); pointer = event.pointerId;
    workspace.classList.add('resizing-panes');
  });
  handle.addEventListener('pointermove', event => {
    if (pointer !== event.pointerId) return;
    const { left } = bounds();
    resize(event.clientX - left - handle.getBoundingClientRect().width / 2);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, event => {
    if (pointer === event.pointerId) stop();
  });
  handle.addEventListener('keydown', event => {
    if (!desktop.matches) return;
    const { width, min, max } = bounds(), current = codePane.getBoundingClientRect().width;
    const step = event.shiftKey ? 40 : 16;
    const next = { ArrowLeft: current - step, ArrowRight: current + step, Home: min, End: max, Enter: width / 2 }[event.key];
    if (next === undefined) return;
    event.preventDefault(); resize(next);
  });
  handle.addEventListener('dblclick', () => resize(bounds().width / 2));
  window.addEventListener('blur', stop);
  desktop.addEventListener('change', refresh);
  new ResizeObserver(refresh).observe(workspace);
  refresh();
  return { refresh };
}
