export const WORDS_PER_MINUTE = 200;

const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
const LINK_TARGET = /\]\([^)]*\)/g;
const HTML_TAG = /<[^>]+>/g;
const TASK_MARKER = /^(\s*(?:[-*+]|\d+[.)])\s+)\[[ xX]\]/gm;

/** Counts prose words, ignoring Markdown punctuation, task markers, link targets and HTML tags. */
export function countWords(markdown: string): number {
  const prose = markdown.replace(TASK_MARKER, '$1').replace(LINK_TARGET, ']').replace(HTML_TAG, ' ');
  return prose.match(WORD)?.length ?? 0;
}

export function readingMinutes(words: number): number {
  return Math.ceil(words / WORDS_PER_MINUTE);
}

const NUMBER = new Intl.NumberFormat();

/** `1,234 words`, or `12 of 1,234 words` while `selected` words are selected. */
export function wordsLabel(words: number, selected: number | null = null, format: Intl.NumberFormat = NUMBER): string {
  const total = `${format.format(words)} ${words === 1 ? 'word' : 'words'}`;
  return selected === null ? total : `${format.format(selected)} of ${total}`;
}

/** `7 min read`, `<1 min read` under a minute, or null when there is nothing to read. */
export function readingLabel(words: number, format: Intl.NumberFormat = NUMBER): string | null {
  if (words === 0) return null;
  return words < WORDS_PER_MINUTE ? '<1 min read' : `${format.format(readingMinutes(words))} min read`;
}
