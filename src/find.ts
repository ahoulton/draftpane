import type { ChangeSpec, EditorState, Text, TransactionSpec } from '@codemirror/state';
import { SearchQuery } from '@codemirror/search';

/**
 * Find and replace logic, free of any DOM so it can be tested against plain `EditorState`s.
 * Matching itself is CodeMirror's (`SearchQuery` cursors: case folding, whole word, regular
 * expressions, surrogate-safe positions); everything on top of it lives here so that counting,
 * highlighting, navigation and replacing all see exactly the same list of matches.
 *
 * Design rule, as in `format.ts`: every action either does exactly the right thing or nothing.
 * - An empty query, or an invalid regular expression, matches nothing.
 * - Zero-length regex matches (`^`, `a*` on "b", lookarounds) are never matches: they are not
 *   counted, highlighted, selected or replaced.
 * - Plain-text queries and replacements are literal; `\n` and `$1` only mean something in
 *   regex mode.
 * - Replace and Replace All do nothing on a read-only document, and Replace All is a single
 *   undoable transaction that skips matches whose replacement would not change them.
 */

export interface FindOptions {
  search: string;
  replace: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
}

export const DEFAULT_FIND_OPTIONS: FindOptions = {
  search: '',
  replace: '',
  caseSensitive: false,
  wholeWord: false,
  regexp: false,
};

/** How many matches are counted up front; past this the count reads e.g. "10000+". */
export const COUNT_LIMIT = 10_000;

/** Longest selection used to seed the find input when the panel opens. */
export const SEED_LIMIT = 500;

export interface Match {
  from: number;
  to: number;
}

const nonEmpty = (_match: string, _state: EditorState, from: number, to: number): boolean => from < to;

/**
 * `accept`, if given, can reject more matches by position (the rendered preview uses it to
 * drop matches made only of the line breaks it inserts between blocks). Pass the same function
 * each time for queries that should compare equal.
 */
export function buildQuery(options: FindOptions, accept?: (from: number, to: number) => boolean): SearchQuery {
  return new SearchQuery({
    search: options.search,
    caseSensitive: options.caseSensitive,
    wholeWord: options.wholeWord,
    regexp: options.regexp,
    // Plain queries are literal (no `\n` escapes); a regex is passed to RegExp as typed.
    literal: true,
    test: accept ? (match, state, from, to) => nonEmpty(match, state, from, to) && accept(from, to) : nonEmpty,
  });
}

/** The reason a regex query is invalid, or null when the query can be searched (or is empty). */
export function regexpError(options: FindOptions): string | null {
  if (!options.regexp || options.search === '') return null;
  try {
    // Same flags CodeMirror compiles with, so this agrees with `SearchQuery.valid`.
    new RegExp(options.search, 'gmu');
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Invalid regular expression';
  }
}

/** CodeMirror's search cursors: `next()` returns the cursor itself, with `match` set for regexes. */
type Cursor = { next(): { done?: boolean; value: Match & { match?: RegExpExecArray } } };

function cursorOf(state: EditorState, query: SearchQuery): Cursor {
  return query.getCursor(state) as unknown as Cursor;
}

/**
 * All matches of a query in one document, enumerated lazily from a single cursor so that
 * huge documents only pay for the part that is needed. Positions are stored in flat arrays.
 */
export class MatchList {
  private readonly froms: number[] = [];
  private readonly tos: number[] = [];
  private cursor: Cursor | null;

  constructor(state: EditorState, readonly query: SearchQuery) {
    this.cursor = query.valid ? cursorOf(state, query) : null;
  }

  /** True once every match has been enumerated. */
  get complete(): boolean {
    return this.cursor === null;
  }

  /** Matches enumerated so far (all of them once `complete`). */
  get length(): number {
    return this.froms.length;
  }

  at(index: number): Match {
    return { from: this.froms[index]!, to: this.tos[index]! };
  }

  private pull(): boolean {
    if (!this.cursor) return false;
    const result = this.cursor.next();
    if (result.done) {
      this.cursor = null;
      return false;
    }
    this.froms.push(result.value.from);
    this.tos.push(result.value.to);
    return true;
  }

  /** Enumerates until at least `count` matches are known, or there are no more. */
  ensureCount(count: number): void {
    while (this.froms.length < count && this.pull());
  }

  /** Enumerates until a match starting after `pos` is known, or there are no more. */
  ensurePast(pos: number): void {
    while ((this.froms.length === 0 || this.froms[this.froms.length - 1]! <= pos) && this.pull());
  }

  finish(): void {
    while (this.pull());
  }

  /** Index of the first match with `from >= pos`, or -1. */
  firstFrom(pos: number): number {
    this.ensurePast(pos - 1);
    const i = lowerBound(this.froms, pos);
    return i < this.froms.length ? i : -1;
  }

  /** Index of the first match ending after `pos` (so overlapping or after it), or -1. */
  firstEndingAfter(pos: number): number {
    this.ensurePast(pos);
    const i = lowerBound(this.tos, pos + 1);
    return i < this.tos.length ? i : -1;
  }

  /** Index of the match covering exactly `from`–`to`, or -1. */
  indexOf(from: number, to: number): number {
    if (from >= to) return -1;
    const i = this.firstFrom(from);
    return i >= 0 && this.froms[i] === from && this.tos[i] === to ? i : -1;
  }
}

function lowerBound(values: readonly number[], target: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const listCache = new WeakMap<Text, MatchList>();

/** The (cached) match list for a document and query. */
export function matchesFor(state: EditorState, query: SearchQuery): MatchList {
  const cached = listCache.get(state.doc);
  if (cached && cached.query.eq(query)) return cached;
  const list = new MatchList(state, query);
  listCache.set(state.doc, list);
  return list;
}

/** Index of the match the main selection covers exactly, or -1. */
export function currentIndex(state: EditorState, list: MatchList): number {
  const { from, to } = state.selection.main;
  return list.indexOf(from, to);
}

/**
 * The match to move to: from the current match to the next (or previous) one, otherwise the
 * first match at or after the selection start (or the last one before it), wrapping around
 * the document. Null when there are no matches.
 */
export function stepMatch(state: EditorState, list: MatchList, direction: 1 | -1): Match | null {
  const sel = state.selection.main;
  const current = currentIndex(state, list);
  if (direction === 1) {
    let target = current >= 0 ? current + 1 : list.firstFrom(sel.from);
    list.ensureCount(Math.max(target + 1, 1));
    if (target < 0 || target >= list.length) target = 0;
    return list.length > 0 ? list.at(target) : null;
  }
  let target: number;
  if (current >= 0) {
    target = current - 1;
  } else {
    const after = list.firstFrom(sel.from);
    target = (after < 0 ? list.length : after) - 1;
  }
  if (target < 0) {
    list.finish();
    target = list.length - 1;
  }
  return target >= 0 ? list.at(target) : null;
}

/** The match find-as-you-type selects: the first at or after the selection start, wrapping. */
export function nearestMatch(state: EditorState, list: MatchList): Match | null {
  const i = list.firstFrom(state.selection.main.from);
  if (i >= 0) return list.at(i);
  list.ensureCount(1);
  return list.length > 0 ? list.at(0) : null;
}

export interface MatchStatus {
  /** 1-based position of the current match, or 0 when the selection is not on a match. */
  current: number;
  /** Matches counted so far; the true total only when `complete`. */
  total: number;
  complete: boolean;
}

export function matchStatus(state: EditorState, list: MatchList): MatchStatus {
  list.ensureCount(COUNT_LIMIT);
  const current = currentIndex(state, list) + 1;
  return { current, total: list.length, complete: list.complete };
}

/** Escapes text so it matches literally inside a `u`-flag regular expression. */
export function escapeRegExp(text: string): string {
  // Only syntax characters (and `/`) may be escaped under the `u` flag; `\-` would be invalid.
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

/**
 * Expands a regex replacement template for one match, VS Code style:
 * `$&` and `$0` insert the whole match, `$1`–`$99` a numbered group (two digits when that
 * group exists), `$<name>` a named group, `$$` a dollar sign, and `\n`, `\t`, `\\` a newline,
 * tab and backslash. A group that did not take part in the match inserts nothing. Anything
 * else, including references to groups that do not exist, is kept as typed.
 */
export function expandReplacement(template: string, match: RegExpExecArray): string {
  const groupCount = match.length - 1;
  let out = '';
  let i = 0;
  while (i < template.length) {
    const ch = template[i]!;
    const next = template[i + 1];
    if (ch === '\\' && (next === 'n' || next === 't' || next === '\\')) {
      out += next === 'n' ? '\n' : next === 't' ? '\t' : '\\';
      i += 2;
      continue;
    }
    if (ch !== '$' || next === undefined) {
      out += ch;
      i += 1;
      continue;
    }
    if (next === '$') {
      out += '$';
      i += 2;
      continue;
    }
    if (next === '&') {
      out += match[0];
      i += 2;
      continue;
    }
    if (next >= '0' && next <= '9') {
      const third = template[i + 2];
      if (third !== undefined && third >= '0' && third <= '9') {
        const two = Number(next + third);
        if (two >= 1 && two <= groupCount) {
          out += match[two] ?? '';
          i += 3;
          continue;
        }
      }
      const one = Number(next);
      if (one === 0) {
        out += match[0];
        i += 2;
        continue;
      }
      if (one <= groupCount) {
        out += match[one] ?? '';
        i += 2;
        continue;
      }
    }
    if (next === '<' && match.groups) {
      const close = template.indexOf('>', i + 2);
      if (close >= 0) {
        const name = template.slice(i + 2, close);
        if (Object.hasOwn(match.groups, name)) {
          out += match.groups[name] ?? '';
          i = close + 1;
          continue;
        }
      }
    }
    out += '$';
    i += 1;
  }
  return out;
}

function replacementFor(options: FindOptions, value: { match?: RegExpExecArray }): string {
  return options.regexp && value.match ? expandReplacement(options.replace, value.match) : options.replace;
}

/** Finds the cursor value (with regex groups) for the match at `from`–`to` by enumerating up to it. */
function matchDetails(state: EditorState, query: SearchQuery, from: number, to: number): { match?: RegExpExecArray } | null {
  const cursor = cursorOf(state, query);
  for (let r = cursor.next(); !r.done; r = cursor.next()) {
    if (r.value.from === from && r.value.to === to) return r.value;
    if (r.value.from > from) return null;
  }
  return null;
}

/** Selects `match`, keeping it in view. */
export function selectMatch(match: Match): TransactionSpec {
  return { selection: { anchor: match.from, head: match.to }, scrollIntoView: true, userEvent: 'select.search' };
}

/**
 * Replace: when the selection is exactly a match, replaces it and selects the next match
 * after the inserted text (wrapping); otherwise only selects the next match, so a first press
 * shows what will be replaced. Null when there is nothing to do.
 */
export function replaceOne(state: EditorState, options: FindOptions): TransactionSpec | null {
  if (state.readOnly) return null;
  const query = buildQuery(options);
  const list = matchesFor(state, query);
  const current = currentIndex(state, list);
  if (current < 0) {
    const next = stepMatch(state, list, 1);
    return next ? selectMatch(next) : null;
  }
  const { from, to } = list.at(current);
  let insert = options.replace;
  if (options.regexp) {
    const details = matchDetails(state, query, from, to);
    if (!details) return null;
    insert = replacementFor(options, details);
  }
  if (insert === state.sliceDoc(from, to)) {
    const next = stepMatch(state, list, 1);
    return next ? selectMatch(next) : null;
  }
  const changes: ChangeSpec = { from, to, insert };
  const after = state.update({ changes }).state;
  const end = from + insert.length;
  const nextList = matchesFor(after, query);
  const i = nextList.firstFrom(end);
  nextList.ensureCount(1);
  const target = i >= 0 ? nextList.at(i) : nextList.length > 0 ? nextList.at(0) : null;
  return {
    changes,
    selection: target ? { anchor: target.from, head: target.to } : { anchor: end },
    scrollIntoView: true,
    userEvent: 'input.replace',
  };
}

/**
 * Replace All as one transaction (one undo step). Matches whose replacement equals their
 * current text are left alone; null when nothing would change.
 */
export function replaceAll(state: EditorState, options: FindOptions): { spec: TransactionSpec; count: number } | null {
  if (state.readOnly) return null;
  const query = buildQuery(options);
  if (!query.valid) return null;
  const changes: { from: number; to: number; insert: string }[] = [];
  const cursor = cursorOf(state, query);
  for (let r = cursor.next(); !r.done; r = cursor.next()) {
    const { from, to } = r.value;
    const insert = replacementFor(options, r.value);
    if (insert !== state.sliceDoc(from, to)) changes.push({ from, to, insert });
  }
  if (changes.length === 0) return null;
  return { spec: { changes, userEvent: 'input.replace.all' }, count: changes.length };
}
