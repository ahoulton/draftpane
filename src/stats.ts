export const WORDS_PER_MINUTE = 200;

const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
const LINK_TARGET = /\]\([^)]*\)/g;
const HTML_TAG = /<[^>]+>/g;

/** Counts prose words, ignoring Markdown punctuation, link targets and HTML tags. */
export function countWords(markdown: string): number {
  const prose = markdown.replace(LINK_TARGET, ']').replace(HTML_TAG, ' ');
  return prose.match(WORD)?.length ?? 0;
}

export function readingMinutes(words: number): number {
  return Math.ceil(words / WORDS_PER_MINUTE);
}
