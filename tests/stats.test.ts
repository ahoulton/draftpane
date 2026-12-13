import { describe, expect, it } from 'vitest';
import { countWords, readingLabel, readingMinutes, wordsLabel } from '../src/stats';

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

  it('does not count a ticked task marker as a word', () => {
    expect(countWords('- [x] first\n- [ ] second\n* [X] third')).toBe(3);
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

describe('status bar labels', () => {
  const en = new Intl.NumberFormat('en-US');

  it('formats word counts with separators, plurals and a selection', () => {
    expect(wordsLabel(1, null, en)).toBe('1 word');
    expect(wordsLabel(1234, null, en)).toBe('1,234 words');
    expect(wordsLabel(0, null, en)).toBe('0 words');
    expect(wordsLabel(1234, 12, en)).toBe('12 of 1,234 words');
  });

  it('shows reading time only when there is something to read', () => {
    expect(readingLabel(0, en)).toBeNull();
    expect(readingLabel(50, en)).toBe('<1 min read');
    expect(readingLabel(200, en)).toBe('1 min read');
    expect(readingLabel(1400, en)).toBe('7 min read');
  });
});
