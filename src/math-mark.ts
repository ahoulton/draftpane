/**
 * Marks the KaTeX output DraftPane inserts into the preview, so preview find can tell it apart
 * from the author's own raw HTML (which may reuse KaTeX's class names). The value is random per
 * page load, and it is added after sanitizing, so a document cannot forge it.
 */
export const MATH_MARK_ATTR = 'data-dp-rendered-math';
export const MATH_MARK = `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

/** Adds the mark to the outermost element of a rendered formula; unchanged if it has no leading tag. */
export function markMath(html: string): string {
  return html.replace(/^<([a-z]+)(?=[\s>])/, `<$1 ${MATH_MARK_ATTR}="${MATH_MARK}"`);
}

export function isMarkedMath(el: Element): boolean {
  return el.getAttribute(MATH_MARK_ATTR) === MATH_MARK;
}
