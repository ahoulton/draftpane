import { EditorState, type TransactionSpec } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { describe, expect, it } from 'vitest';
import {
  COUNT_LIMIT,
  DEFAULT_FIND_OPTIONS,
  buildQuery,
  escapeRegExp,
  expandReplacement,
  matchStatus,
  matchesFor,
  nearestMatch,
  regexpError,
  replaceAll,
  replaceOne,
  stepMatch,
  type FindOptions,
} from '../src/find';

const opts = (o: Partial<FindOptions>): FindOptions => ({ ...DEFAULT_FIND_OPTIONS, ...o });

function stateOf(doc: string, anchor = 0, head = anchor, extra: { readOnly?: boolean } = {}): EditorState {
  return EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [history(), ...(extra.readOnly ? [EditorState.readOnly.of(true)] : [])],
  });
}

function matches(doc: string, o: Partial<FindOptions>): [number, number][] {
  const state = stateOf(doc);
  const list = matchesFor(state, buildQuery(opts(o)));
  list.finish();
  return Array.from({ length: list.length }, (_, i) => {
    const m = list.at(i);
    return [m.from, m.to];
  });
}

function run(state: EditorState, spec: TransactionSpec): EditorState {
  return state.update(spec).state;
}

function sel(state: EditorState): [number, number] {
  return [state.selection.main.from, state.selection.main.to];
}

describe('matching', () => {
  it('matches nothing for an empty query', () => {
    expect(matches('abc', { search: '' })).toEqual([]);
  });

  it('treats plain queries literally, backslashes included', () => {
    expect(matches('a\\nb\na', { search: '\\n' })).toEqual([[1, 3]]);
    expect(matches('a.b axb', { search: 'a.b' })).toEqual([[0, 3]]);
  });

  it('respects match case and whole word', () => {
    expect(matches('Foo foo food', { search: 'foo' })).toEqual([[0, 3], [4, 7], [8, 11]]);
    expect(matches('Foo foo food', { search: 'foo', caseSensitive: true })).toEqual([[4, 7], [8, 11]]);
    expect(matches('Foo foo food', { search: 'foo', wholeWord: true })).toEqual([[0, 3], [4, 7]]);
    expect(matches('Foo foo food', { search: 'fo+', regexp: true, wholeWord: true, caseSensitive: true })).toEqual([[4, 7]]);
  });

  it('reports invalid regexes and matches nothing with them', () => {
    expect(regexpError(opts({ search: '(a', regexp: true }))).not.toBeNull();
    expect(regexpError(opts({ search: '(a', regexp: false }))).toBeNull();
    expect(regexpError(opts({ search: '', regexp: true }))).toBeNull();
    expect(matches('(a', { search: '(a', regexp: true })).toEqual([]);
    expect(buildQuery(opts({ search: '(a', regexp: true })).valid).toBe(false);
  });

  it('never matches zero-length regex results', () => {
    expect(matches('ab\ncd', { search: '^', regexp: true })).toEqual([]);
    expect(matches('ab', { search: '(?=b)', regexp: true })).toEqual([]);
    expect(matches('baaab', { search: 'a*', regexp: true })).toEqual([[1, 4]]);
    expect(matches('x\n\ny', { search: '^$', regexp: true })).toEqual([]);
  });

  it('finds multi-line regex matches', () => {
    expect(matches('ab\ncd', { search: 'b\\nc', regexp: true })).toEqual([[1, 4]]);
  });

  it('keeps astral characters whole', () => {
    expect(matches('a😀b😀', { search: '😀' })).toEqual([[1, 3], [4, 6]]);
    expect(matches('a😀b', { search: '.', regexp: true })).toEqual([[0, 1], [1, 3], [3, 4]]);
  });
});

describe('navigation', () => {
  const o = buildQuery(opts({ search: 'ab' }));
  // matches at 0, 4, 8
  const doc = 'ab  ab  ab';

  it('steps forward from the cursor and wraps', () => {
    let state = stateOf(doc, 2);
    const step = (dir: 1 | -1) => {
      const m = stepMatch(state, matchesFor(state, o), dir)!;
      state = run(state, { selection: { anchor: m.from, head: m.to } });
      return sel(state);
    };
    expect(step(1)).toEqual([4, 6]);
    expect(step(1)).toEqual([8, 10]);
    expect(step(1)).toEqual([0, 2]);
    expect(step(-1)).toEqual([8, 10]);
    expect(step(-1)).toEqual([4, 6]);
  });

  it('steps backward from a cursor between matches', () => {
    const state = stateOf(doc, 7);
    expect(stepMatch(state, matchesFor(state, o), -1)).toEqual({ from: 4, to: 6 });
  });

  it('selects a match starting at the cursor', () => {
    const state = stateOf(doc, 4);
    expect(stepMatch(state, matchesFor(state, o), 1)).toEqual({ from: 4, to: 6 });
    expect(nearestMatch(state, matchesFor(state, o))).toEqual({ from: 4, to: 6 });
  });

  it('wraps find-as-you-type to the first match', () => {
    const state = stateOf(doc, 9);
    expect(nearestMatch(state, matchesFor(state, o))).toEqual({ from: 0, to: 2 });
  });

  it('returns null when nothing matches', () => {
    const state = stateOf(doc, 0);
    const none = buildQuery(opts({ search: 'zz' }));
    expect(stepMatch(state, matchesFor(state, none), 1)).toBeNull();
    expect(stepMatch(state, matchesFor(state, none), -1)).toBeNull();
    expect(nearestMatch(state, matchesFor(state, none))).toBeNull();
  });
});

describe('match status', () => {
  it('reports the current match and the total', () => {
    const state = stateOf('ab ab ab', 3, 5);
    expect(matchStatus(state, matchesFor(state, buildQuery(opts({ search: 'ab' }))))).toEqual({ current: 2, total: 3, complete: true });
    const off = stateOf('ab ab ab', 1);
    expect(matchStatus(off, matchesFor(off, buildQuery(opts({ search: 'ab' })))).current).toBe(0);
  });

  it('stops counting at the limit in huge documents', () => {
    const state = stateOf('x'.repeat(COUNT_LIMIT * 5));
    const status = matchStatus(state, matchesFor(state, buildQuery(opts({ search: 'x' }))));
    expect(status).toEqual({ current: 0, total: COUNT_LIMIT, complete: false });
  });

  it('still navigates past the counted matches', () => {
    const doc = 'x'.repeat(COUNT_LIMIT * 2);
    const state = stateOf(doc, doc.length - 1);
    const list = matchesFor(state, buildQuery(opts({ search: 'x' })));
    matchStatus(state, list);
    expect(stepMatch(state, list, 1)).toEqual({ from: doc.length - 1, to: doc.length });
    const start = stateOf(doc, 0, 1);
    expect(stepMatch(start, matchesFor(start, buildQuery(opts({ search: 'x' }))), -1)).toEqual({ from: doc.length - 1, to: doc.length });
  });
});

describe('replace', () => {
  it('selects the next match first when the selection is not a match', () => {
    const state = stateOf('foo foo', 1);
    const spec = replaceOne(state, opts({ search: 'foo', replace: 'bar' }))!;
    const next = run(state, spec);
    expect(next.doc.toString()).toBe('foo foo');
    expect(sel(next)).toEqual([4, 7]);
  });

  it('replaces the selected match and selects the next one', () => {
    const state = stateOf('foo foo foo', 4, 7);
    const next = run(state, replaceOne(state, opts({ search: 'foo', replace: 'x' }))!);
    expect(next.doc.toString()).toBe('foo x foo');
    expect(sel(next)).toEqual([6, 9]);
  });

  it('wraps to the first match after the last one', () => {
    const state = stateOf('foo foo', 4, 7);
    const next = run(state, replaceOne(state, opts({ search: 'foo', replace: 'x' }))!);
    expect(next.doc.toString()).toBe('foo x');
    expect(sel(next)).toEqual([0, 3]);
  });

  it('does not re-match text it just inserted', () => {
    const state = stateOf('a a', 0, 1);
    const next = run(state, replaceOne(state, opts({ search: 'a', replace: 'aa' }))!);
    expect(next.doc.toString()).toBe('aa a');
    expect(sel(next)).toEqual([3, 4]);
  });

  it('leaves a cursor after the replacement when no match is left', () => {
    const state = stateOf('foo', 0, 3);
    const next = run(state, replaceOne(state, opts({ search: 'foo', replace: 'ba' }))!);
    expect(next.doc.toString()).toBe('ba');
    expect(sel(next)).toEqual([2, 2]);
  });

  it('only moves on when the replacement equals the match', () => {
    const state = stateOf('foo foo', 0, 3);
    const next = run(state, replaceOne(state, opts({ search: 'foo', replace: 'foo' }))!);
    expect(next.doc.toString()).toBe('foo foo');
    expect(sel(next)).toEqual([4, 7]);
  });

  it('expands regex groups for the selected match', () => {
    const state = stateOf('Line 1\nLine 22', 7, 14);
    const next = run(state, replaceOne(state, opts({ search: 'Line (\\d+)', regexp: true, replace: 'L$1' }))!);
    expect(next.doc.toString()).toBe('Line 1\nL22');
  });

  it('does nothing on read-only documents or without matches', () => {
    expect(replaceOne(stateOf('foo', 0, 3, { readOnly: true }), opts({ search: 'foo', replace: 'x' }))).toBeNull();
    expect(replaceAll(stateOf('foo', 0, 0, { readOnly: true }), opts({ search: 'foo', replace: 'x' }))).toBeNull();
    expect(replaceOne(stateOf('foo'), opts({ search: 'zz', replace: 'x' }))).toBeNull();
    expect(replaceAll(stateOf('foo'), opts({ search: '', replace: 'x' }))).toBeNull();
    expect(replaceAll(stateOf('foo'), opts({ search: '(', regexp: true, replace: 'x' }))).toBeNull();
    expect(replaceAll(stateOf('ab'), opts({ search: '^', regexp: true, replace: '> ' }))).toBeNull();
  });

  it('replaces all in one undoable transaction', () => {
    const state = stateOf('a1 b22 c333');
    const result = replaceAll(state, opts({ search: '(\\w)(\\d+)', regexp: true, replace: '$2$1' }))!;
    expect(result.count).toBe(3);
    let next = run(state, result.spec);
    expect(next.doc.toString()).toBe('1a 22b 333c');
    undo({ state: next, dispatch: (tr) => (next = tr.state) });
    expect(next.doc.toString()).toBe('a1 b22 c333');
  });

  it('skips matches that would not change', () => {
    const result = replaceAll(stateOf('Foo foo'), opts({ search: 'foo', replace: 'foo' }))!;
    expect(result.count).toBe(1);
    expect(replaceAll(stateOf('foo foo'), opts({ search: 'foo', replace: 'foo' }))).toBeNull();
  });

  it('inserts plain replacements literally', () => {
    const state = stateOf('a.b');
    expect(run(state, replaceAll(state, opts({ search: '.', replace: '$&\\n' }))!.spec).doc.toString()).toBe('a$&\\nb');
  });

  it('can insert newlines in regex mode', () => {
    const state = stateOf('a,b');
    expect(run(state, replaceAll(state, opts({ search: ',', regexp: true, replace: '\\n' }))!.spec).doc.toString()).toBe('a\nb');
  });
});

describe('expandReplacement', () => {
  const m = /(?<first>a)(b)?(c)(d)(e)(f)(g)(h)(i)(j)(k)/u.exec('acdefghijk')!;
  it.each([
    ['$1', 'a'],
    ['$2', ''],
    ['$11', 'k'],
    ['$12', 'a2'],
    ['$&', 'acdefghijk'],
    ['$0', 'acdefghijk'],
    ['$$1', '$1'],
    ['$<first>', 'a'],
    ['$<nope>', '$<nope>'],
    ['$<first', '$<first'],
    ['$', '$'],
    ['$x', '$x'],
    ['\\n\\t\\\\', '\n\t\\'],
    ['\\x', '\\x'],
    ['\\', '\\'],
  ])('%s', (template, expected) => {
    expect(expandReplacement(template, m)).toBe(expected);
  });

  it('keeps references to groups that do not exist', () => {
    expect(expandReplacement('$1 $<a>', /x/.exec('x')!)).toBe('$1 $<a>');
  });
});

describe('escapeRegExp', () => {
  it('produces a u-flag pattern matching the text literally', () => {
    const text = 'a.b*c+(d)[e]{f}|g^h$i\\j/k-l?';
    const re = new RegExp(escapeRegExp(text), 'u');
    expect(re.exec(`xx${text}yy`)?.[0]).toBe(text);
  });
});
