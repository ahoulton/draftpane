import { describe, expect, it } from 'vitest';
import { countWords, readingMinutes } from '../src/stats';

describe('countWords', () => {
  it('counts plain prose words', () => {
    expect(countWords('The quick brown fox jumps over the lazy dog')).toBe(9);
  });

  it('ignores markdown punctuation and counts heading content', () => {
    expect(countWords('# A Tale of Two Cities\n\nIt was the best of times.')).toBe(11);
  });

  it('ignores link targets but keeps link text', () => {
    expect(countWords('see the [docs](https://example.com/page) for details')).toBe(5);
  });

  it('ignores inline HTML tags', () => {
    expect(countWords('a <b>bold</b> word')).toBe(3);
  });

  it('joins hyphenated and apostrophe words as one', () => {
    expect(countWords("state-of-the-art isn't two")).toBe(3);
  });

  it('returns zero for punctuation-only input', () => {
    expect(countWords('# --- ***')).toBe(0);
  });
});

describe('readingMinutes', () => {
  it('rounds up to at least one minute for any content', () => {
    expect(readingMinutes(1)).toBe(1);
  });

  it('uses 200 words per minute', () => {
    expect(readingMinutes(200)).toBe(1);
    expect(readingMinutes(201)).toBe(2);
    expect(readingMinutes(0)).toBe(0);
  });
});
