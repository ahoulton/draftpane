/**
 * Keeps the reader's place when switching between the editor and the rendered preview. The
 * preview's blocks carry the source line they start on (`data-line`, see `render.ts`); a place
 * is a fractional 0-based source line, interpolated between neighbouring blocks.
 */

interface LineBlock {
  el: HTMLElement;
  line: number;
}

/** Rendered blocks with a source line, in document order, skipping hidden ones (closed `<details>`). */
function lineBlocks(preview: HTMLElement): LineBlock[] {
  const blocks: LineBlock[] = [];
  for (const el of preview.querySelectorAll<HTMLElement>('[data-line]')) {
    const line = Number(el.dataset.line);
    if (Number.isFinite(line) && el.getClientRects().length > 0) blocks.push({ el, line });
  }
  return blocks;
}

/** The next block that starts on a later source line than `blocks[index]`, if any. */
function nextLater(blocks: LineBlock[], index: number): LineBlock | undefined {
  const line = blocks[index]!.line;
  for (let i = index + 1; i < blocks.length; i++) if (blocks[i]!.line > line) return blocks[i];
  return undefined;
}

/** Where text sits at the top of the preview: below its top padding (which also clears an open find panel). */
function readingEdge(preview: HTMLElement): number {
  return preview.getBoundingClientRect().top + (parseFloat(getComputedStyle(preview).paddingTop) || 0);
}

/** Scrolls the preview (and only the preview) so `target` starts at the reading edge. */
export function scrollPreviewTo(preview: HTMLElement, target: Element): void {
  preview.scrollTop += target.getBoundingClientRect().top - readingEdge(preview);
}

/** The source line at the top of the preview's visible area, or 0 at the very top. */
export function previewTopLine(preview: HTMLElement): number {
  if (preview.scrollTop <= 0) return 0;
  const top = readingEdge(preview);
  const blocks = lineBlocks(preview);
  // The last block that starts at or above the top edge is the innermost one there.
  let index = -1;
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i]!.el.getBoundingClientRect().top <= top) index = i;
    else break;
  }
  if (index < 0) return blocks[0]?.line ?? 0;
  const block = blocks[index]!;
  const start = block.el.getBoundingClientRect().top;
  const next = nextLater(blocks, index);
  if (!next) return block.line;
  const end = next.el.getBoundingClientRect().top;
  return end > start ? block.line + Math.min(1, Math.max(0, (top - start) / (end - start))) * (next.line - block.line) : block.line;
}

/** The source lines the preview currently shows, from its top edge to its bottom edge. */
export function previewVisibleLines(preview: HTMLElement): { top: number; bottom: number } {
  const top = previewTopLine(preview);
  const end = preview.getBoundingClientRect().bottom;
  let bottom = top;
  for (const { el, line } of lineBlocks(preview)) {
    if (el.getBoundingClientRect().top >= end) break;
    bottom = Math.max(bottom, line);
  }
  return { top, bottom };
}

/** Scrolls the preview so source line `line` (fractional, 0-based) is at the top. */
export function scrollPreviewToLine(preview: HTMLElement, line: number): void {
  const blocks = lineBlocks(preview);
  let index = -1;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (block.line > line) break;
    // Of blocks starting on the same line (a list and its first item), keep the outermost.
    if (index < 0 || block.line > blocks[index]!.line) index = i;
  }
  if (line <= 0 || index < 0) {
    preview.scrollTop = 0;
    return;
  }
  const origin = preview.getBoundingClientRect().top - preview.scrollTop;
  const block = blocks[index]!;
  let y = block.el.getBoundingClientRect().top - origin;
  const next = nextLater(blocks, index);
  if (next) {
    const nextY = next.el.getBoundingClientRect().top - origin;
    y += ((line - block.line) / (next.line - block.line)) * Math.max(0, nextY - y);
  }
  preview.scrollTop = Math.max(0, y - (parseFloat(getComputedStyle(preview).paddingTop) || 0));
}

/** The source line of the block holding a selection made in the preview, or null. */
export function previewSelectionLine(preview: HTMLElement): number | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const node = selection.getRangeAt(0).startContainer;
  if (!preview.contains(node)) return null;
  const el = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-line]');
  return el && preview.contains(el) ? Number(el.dataset.line) : null;
}
