import { describe, expect, it } from 'vitest';
import { decodeDraft, encodeDraft } from '../src/draft-codec';

/** Deterministic pseudo-random text mixing ASCII, accents, CJK and astral emoji. */
function sampleText(length: number, seed: number): string {
  const alphabet = ['a', 'b', ' ', '\n', '#', 'é', '中', '😀', '*', 'z'];
  let state = seed;
  let text = '';
  while (text.length < length) {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    text += alphabet[state % alphabet.length];
  }
  return text;
}

function isStorageSafe(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit < 0x20 || (unit >= 0xd800 && unit <= 0xdfff)) return false;
  }
  return true;
}

describe('draft codec', () => {
  it('round-trips text of every packed length parity', () => {
    for (let length = 0; length < 300; length++) {
      const text = sampleText(length, length + 1);
      expect(decodeDraft(encodeDraft(text))).toBe(text);
    }
  });

  it('round-trips the empty string', () => {
    expect(decodeDraft(encodeDraft(''))).toBe('');
  });

  it('stores typical Markdown far smaller than the raw text, using only storage-safe code units', () => {
    const text = Array.from(
      { length: 200 },
      (_, i) => `## Section ${i}\n\nSome **bold** prose with a [link](https://example.com/${i}) and \`code\`.\n`,
    ).join('\n');
    const stored = encodeDraft(text);
    expect(stored.length).toBeLessThan(text.length / 4);
    expect(isStorageSafe(stored)).toBe(true);
    expect(decodeDraft(stored)).toBe(text);
  });

  it('never stores more than one character beyond the raw text', () => {
    for (const text of ['a', 'hi', 'x7#Q', sampleText(12, 99)]) {
      expect(encodeDraft(text).length).toBeLessThanOrEqual(text.length + 1);
      expect(decodeDraft(encodeDraft(text))).toBe(text);
    }
  });

  it('keeps lone surrogates intact', () => {
    const text = `${'broken \uD83D pair '.repeat(50)}\uDE00`;
    expect(decodeDraft(encodeDraft(text))).toBe(text);
  });

  it('keeps a leading byte order mark', () => {
    const text = `\uFEFF# Title\n${'body line\n'.repeat(50)}`;
    expect(encodeDraft(text)[0]).not.toBe('r');
    expect(decodeDraft(encodeDraft(text))).toBe(text);
  });

  it('rejects values it did not produce', () => {
    expect(() => decodeDraft('')).toThrow();
    expect(() => decodeDraft('plain legacy text')).toThrow();
    expect(() => decodeDraft('d\u0001\u0002')).toThrow();
  });
});
