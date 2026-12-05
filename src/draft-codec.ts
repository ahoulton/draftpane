import { deflateSync, inflateSync } from 'fflate';

// Draft bodies are stored as a one-character format tag followed by the payload:
//   RAW            the text itself, used when compression would not make it shorter
//   DEFLATE_EVEN / DEFLATE_ODD
//                  raw-deflated UTF-8, packed 15 bits per UTF-16 code unit; the tag records
//                  the parity of the byte count, which is all unpacking needs to drop padding.
// Packed code units stay within U+0020–U+801F, so a stored value never holds control
// characters or lone surrogates, which browsers may mangle in localStorage.
const RAW = 'r';
const DEFLATE_EVEN = 'd';
const DEFLATE_ODD = 'D';

const BITS = 15;
const MASK = (1 << BITS) - 1;
const OFFSET = 0x20;
/** Keeps `String.fromCharCode(...chunk)` well under engine argument limits. */
const CHUNK = 8192;

const utf8Encoder = new TextEncoder();
// `ignoreBOM`: a leading U+FEFF is draft content, not a signature to strip.
const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Encodes a draft for localStorage; never longer than the text plus the one-character tag. */
export function encodeDraft(text: string): string {
  // UTF-8 cannot carry lone surrogates; keep such text verbatim rather than lose them.
  if (!text.isWellFormed()) return RAW + text;
  const bytes = deflateSync(utf8Encoder.encode(text));
  if (Math.ceil((bytes.length * 8) / BITS) >= text.length) return RAW + text;
  return (bytes.length % 2 === 0 ? DEFLATE_EVEN : DEFLATE_ODD) + pack(bytes);
}

/** Throws when `stored` is not a value produced by `encodeDraft`. */
export function decodeDraft(stored: string): string {
  const tag = stored[0];
  const payload = stored.slice(1);
  if (tag === RAW) return payload;
  if (tag === DEFLATE_EVEN || tag === DEFLATE_ODD) {
    return utf8Decoder.decode(inflateSync(unpack(payload, tag === DEFLATE_ODD)));
  }
  throw new Error('Unrecognised draft encoding');
}

function pack(bytes: Uint8Array): string {
  const units = new Uint16Array(Math.ceil((bytes.length * 8) / BITS));
  let acc = 0;
  let bits = 0;
  let next = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    if (bits >= BITS) {
      bits -= BITS;
      units[next++] = OFFSET + ((acc >>> bits) & MASK);
      acc &= (1 << bits) - 1;
    }
  }
  if (bits > 0) units[next] = OFFSET + ((acc << (BITS - bits)) & MASK);
  let packed = '';
  for (let start = 0; start < units.length; start += CHUNK) {
    packed += String.fromCharCode(...units.subarray(start, start + CHUNK));
  }
  return packed;
}

function unpack(packed: string, oddLength: boolean): Uint8Array {
  // m code units carry floor(15m / 8) whole bytes, or one fewer; parity tells which.
  let length = Math.floor((packed.length * BITS) / 8);
  if (length % 2 !== (oddLength ? 1 : 0)) length--;
  const bytes = new Uint8Array(length);
  let acc = 0;
  let bits = 0;
  let next = 0;
  for (let i = 0; i < packed.length && next < length; i++) {
    const unit = packed.charCodeAt(i) - OFFSET;
    if (unit < 0 || unit > MASK) throw new Error('Corrupt draft data');
    acc = (acc << BITS) | unit;
    bits += BITS;
    while (bits >= 8 && next < length) {
      bits -= 8;
      bytes[next++] = (acc >>> bits) & 0xff;
    }
    acc &= (1 << bits) - 1;
  }
  return bytes;
}
