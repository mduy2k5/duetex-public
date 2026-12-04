// Native selection stays in the PDF. Only the source editor's model selection
// is moved, so copying selected PDF text continues to work.
export function pdfSourcePoint({ event, selection, pages, views }) {
  if (event.button > 0) return null;
  let target = event.target, rect = null, text = '';
  if (selection?.rangeCount && !selection.isCollapsed) {
    const range = selection.getRangeAt(0);
    if (!pages.contains(range.startContainer) || !pages.contains(range.endContainer)) return null;
    target = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
    rect = [...range.getClientRects()].find(r => r.width > 0 && r.height > 0);
    text = selection.toString();
  }
  const span = target?.closest?.('[data-pdf-item]');
  const element = target?.closest?.('.pdf-page');
  const view = views.find(v => v.element === element);
  if (!view || (!span && !rect)) return null;
  const bounds = element.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  const viewport = view.page.getViewport({ scale: view.scale });
  const px = rect ? rect.left + Math.min(rect.width / 2, 4) : event.clientX;
  const py = rect ? rect.top + rect.height / 2 : event.clientY;
  const [x, pdfY] = viewport.convertToPdfPoint((px - bounds.left) * viewport.width / bounds.width, (py - bounds.top) * viewport.height / bounds.height);
  const top = viewport.rawDims.pageY + viewport.rawDims.pageHeight;
  const item = view.textItems?.[Number(span?.dataset.pdfItem)];
  // Snap to the selected text run's baseline, avoiding a font ascent mismatch.
  const y = item && Math.abs(item.transform[1]) < .0001 ? top - item.transform[5] : top - pdfY;
  return { pageNumber: view.number, x, y, text: text || item?.str || '' };
}
