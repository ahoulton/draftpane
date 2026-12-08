import { EditorSelection, type ChangeSpec, type SelectionRange, type TransactionSpec } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import type { EditorView, KeyBinding } from '@codemirror/view';

/**
 * Shared Markdown formatting commands. The keyboard shortcuts in `formatKeymap()` and any
 * toolbar UI both go through `runFormat()`, so there is a single implementation of each action.
 *
 * Underline has no Markdown syntax, so it is written as `<u>…</u>`, which `renderMarkdown()`
 * keeps (raw HTML is enabled and DOMPurify allows `<u>`).
 */

export type FormatId =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strikethrough'
  | 'code'
  | 'link'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'heading4'
  | 'heading5'
  | 'heading6'
  | 'bulletList'
  | 'numberedList'
  | 'taskList'
  | 'quote';

export interface FormatCommand {
  id: FormatId;
  label: string;
  /** CodeMirror key spec, where `Mod` is Ctrl (or Cmd on macOS). */
  keys: string;
  run: (view: EditorView) => boolean;
}

type Dispatcher = (state: EditorView['state'], range: SelectionRange) => { changes: ChangeSpec; range: SelectionRange };

function editable(view: EditorView): boolean {
  return !view.state.readOnly;
}

function runPerRange(view: EditorView, fn: Dispatcher): boolean {
  if (!editable(view)) return false;
  const spec: TransactionSpec = {
    ...view.state.changeByRange((range) => fn(view.state, range)),
    scrollIntoView: true,
    userEvent: 'input.format',
  };
  view.dispatch(spec);
  return true;
}

function countRun(text: string, ch: string, fromEnd: boolean): number {
  let n = 0;
  while (n < text.length && text[fromEnd ? text.length - 1 - n : n] === ch) n++;
  return n;
}

/** Shrinks a range so it no longer starts or ends on whitespace (`** word **` is not bold). */
function trimRange(state: EditorView['state'], range: SelectionRange): { from: number; to: number } {
  let { from, to } = range;
  const text = state.sliceDoc(from, to);
  if (text.trim() === '') return { from: range.to, to: range.to };
  from += text.length - text.trimStart().length;
  to -= text.length - text.trimEnd().length;
  return { from, to };
}

type Result = ReturnType<Dispatcher>;

const LINE_PREFIX = /^\s*(?:>\s?)*(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?(?:#{1,6}\s+)?/;

/** Whether a position sits inside a fenced or indented code block, whose text is literal. */
function inCodeBlock(state: EditorView['state'], pos: number): boolean {
  const tree = ensureSyntaxTree(state, state.doc.length, 100);
  for (let node = tree?.resolveInner(pos, 1) ?? null; node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true;
  }
  return false;
}

/**
 * Applies an inline edit to each line of a multi-line selection separately, inside the line's
 * block markers. Markers cannot pair across Markdown blocks (blank lines, headings, list items),
 * and a line's own `# `, `- ` or `> ` prefix is not text to format. Lines in code blocks are skipped.
 */
function perLine(state: EditorView['state'], range: SelectionRange, apply: (from: number, to: number) => Result): Result {
  if (range.empty) return apply(range.from, range.to);
  const parts: { from: number; to: number }[] = [];
  const first = state.doc.lineAt(range.from).number;
  const last = state.doc.lineAt(range.to).number;
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    if (inCodeBlock(state, line.from) && first !== last) continue;
    const prefix = LINE_PREFIX.exec(line.text)![0];
    let end = line.to;
    if (/#{1,6}\s+$/.test(prefix)) end -= /\s+#+\s*$/.exec(line.text.slice(prefix.length))?.[0].length ?? 0;
    const piece = trimRange(state, EditorSelection.range(Math.max(range.from, line.from + prefix.length), Math.min(range.to, end)));
    if (piece.from < piece.to) parts.push(piece);
  }
  if (parts.length === 0) return { changes: [], range };
  if (parts.length === 1) return apply(parts[0]!.from, parts[0]!.to);
  const set = state.changes(parts.map((part) => apply(part.from, part.to).changes));
  // The result includes the markers so repeating the shortcut sees each line as already wrapped.
  return { changes: set, range: EditorSelection.range(set.mapPos(parts[0]!.from, -1), set.mapPos(parts[parts.length - 1]!.to, 1)) };
}

/**
 * Toggles an inline marker around each selection (or inserts an empty pair at a cursor).
 * `*` markers count runs of asterisks, so italic (`*`) and bold (`**`) toggle independently
 * and combine as `***text***`.
 */
function toggleInline(view: EditorView, open: string, close: string = open): boolean {
  return runPerRange(view, (state, range) => perLine(state, range, (from, to) => {
    const inside = state.sliceDoc(from, to);
    const before = state.sliceDoc(Math.max(0, from - open.length * 4), from);
    const after = state.sliceDoc(to, to + close.length * 4);

    if (open === '*' || open === '**') {
      const need = open.length;
      // `inside` wins when the markers are part of the selection, otherwise look just outside it.
      const inLead = countRun(inside, '*', false);
      const inTrail = countRun(inside, '*', true);
      const useInside = inside.length > inLead && inLead > 0 && inTrail > 0;
      const lead = useInside ? inLead : countRun(before, '*', true);
      const trail = useInside ? inTrail : countRun(after, '*', false);
      const run = Math.min(lead, trail);
      const active = need === 1 ? run % 2 === 1 : run >= 2;
      if (active) {
        return removeMarkers(from, to, need, useInside);
      }
      return addMarkers(from, to, open, close);
    }

    if (inside.startsWith(open) && inside.endsWith(close) && inside.length >= open.length + close.length) {
      return removeMarkers(from, to, open.length, true, close.length);
    }
    if (before.endsWith(open) && after.startsWith(close)) {
      return removeMarkers(from, to, open.length, false, close.length);
    }
    return addMarkers(from, to, open, close);
  }));
}

function addMarkers(from: number, to: number, open: string, close: string): ReturnType<Dispatcher> {
  const changes: ChangeSpec = [
    { from, insert: open },
    { from: to, insert: close },
  ];
  // An empty selection puts the cursor between the markers; otherwise keep the text selected.
  return {
    changes,
    range: from === to ? EditorSelection.cursor(from + open.length) : EditorSelection.range(from + open.length, to + open.length),
  };
}

function removeMarkers(from: number, to: number, openLen: number, inside: boolean, closeLen: number = openLen): ReturnType<Dispatcher> {
  if (inside) {
    return {
      changes: [
        { from, to: from + openLen },
        { from: to - closeLen, to },
      ],
      range: EditorSelection.range(from, to - openLen - closeLen),
    };
  }
  return {
    changes: [
      { from: from - openLen, to: from },
      { from: to, to: to + closeLen },
    ],
    range: EditorSelection.range(from - openLen, to - openLen),
  };
}

function maxRun(text: string, ch: string): number {
  let max = 0;
  for (const m of text.matchAll(new RegExp(`${ch}+`, 'g'))) max = Math.max(max, m[0].length);
  return max;
}

function hasRunOfLength(text: string, ch: string, n: number): boolean {
  return [...text.matchAll(new RegExp(`${ch}+`, 'g'))].some((m) => m[0].length === n);
}

/**
 * Toggles an inline code span. The delimiter is one backtick longer than the longest run in the
 * text, and content that starts or ends with a backtick is padded with a space, as CommonMark requires.
 */
function toggleCode(view: EditorView): boolean {
  return runPerRange(view, (state, range) => perLine(state, range, (from, to) => {
    const inside = state.sliceDoc(from, to);

    const wrapped = /^(`+)( ?)([\s\S]*?)\2\1$/.exec(inside);
    if (wrapped && inside.length > 2 * wrapped[1]!.length && !hasRunOfLength(wrapped[3]!, '`', wrapped[1]!.length)) {
      return removeMarkers(from, to, wrapped[1]!.length + wrapped[2]!.length, true);
    }
    const before = state.sliceDoc(Math.max(0, from - 64), from);
    const after = state.sliceDoc(to, to + 64);
    const open = /(`+)( ?)$/.exec(before);
    const close = /^( ?)(`+)/.exec(after);
    if (open && close && open[1]!.length === close[2]!.length && open[2]!.length === close[1]!.length && !hasRunOfLength(inside, '`', open[1]!.length)) {
      return removeMarkers(from, to, open[0].length, false, close[0].length);
    }
    const delimiter = '`'.repeat(maxRun(inside, '`') + 1);
    const pad = inside.startsWith('`') || inside.endsWith('`') ? ' ' : '';
    return addMarkers(from, to, delimiter + pad, pad + delimiter);
  }));
}

const URL_LIKE = /^(?:https?:\/\/|mailto:)\S+$/i;

/** The inline `[label](url)` link containing the selection (strictly inside it for a cursor), found from the syntax tree. */
function enclosingLink(state: EditorView['state'], range: SelectionRange): { from: number; to: number; label: string } | null {
  const tree = ensureSyntaxTree(state, state.doc.length, 100);
  if (!tree) return null;
  for (let node: { name: string; from: number; to: number; parent: unknown } | null = tree.resolveInner(range.from, 1); node; ) {
    if (node.name === 'Link') {
      const link = node as ReturnType<typeof tree.resolveInner>;
      const inside = range.empty ? range.from > link.from && range.to < link.to : range.from >= link.from && range.to <= link.to;
      const marks: { from: number; to: number }[] = [];
      for (let child = link.firstChild; child; child = child.nextSibling) if (child.name === 'LinkMark') marks.push(child);
      // Four marks means `[…](…)`; reference links like `[a][b]` are left alone.
      if (inside && marks.length === 4 && state.sliceDoc(marks[2]!.from, marks[2]!.to) === '(') {
        return { from: link.from, to: link.to, label: state.sliceDoc(marks[0]!.to, marks[1]!.from) };
      }
    }
    node = (node.parent as typeof node) ?? null;
  }
  return null;
}

function insertLink(view: EditorView): boolean {
  return runPerRange(view, (state, range) => {
    const { from, to } = trimRange(state, range);
    const text = state.sliceDoc(from, to);
    const link = enclosingLink(state, range);
    if (link) {
      return { changes: { from: link.from, to: link.to, insert: link.label }, range: EditorSelection.range(link.from, link.from + link.label.length) };
    }
    if (URL_LIKE.test(text)) {
      // A pasted URL becomes the target; the cursor lands in the empty label.
      return { changes: { from, to, insert: `[](${text})` }, range: EditorSelection.cursor(from + 1) };
    }
    const insert = `[${text}]()`;
    // Cursor goes between the parentheses so the URL can be typed straight away.
    return { changes: { from, to, insert }, range: EditorSelection.cursor(from + insert.length - 1) };
  });
}

interface LineFormat {
  /** Matches the prefix this format owns, after indentation. */
  owned: RegExp;
  /** Builds the prefix for the n-th (0-based) non-blank line. */
  prefix: (index: number) => string;
  /** Whether a line already carries exactly this format (used to toggle it off). */
  has: (rest: string) => boolean;
}

const LIST_PREFIX = /^(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d{1,9}[.)]\s+)/;

function lineFormats(): Record<string, LineFormat> {
  const heading = (level: number): LineFormat => ({
    owned: /^#{1,6}\s+/,
    prefix: () => `${'#'.repeat(level)} `,
    has: (rest) => new RegExp(`^#{${level}}\\s+`).test(rest),
  });
  return {
    heading1: heading(1),
    heading2: heading(2),
    heading3: heading(3),
    heading4: heading(4),
    heading5: heading(5),
    heading6: heading(6),
    bulletList: { owned: LIST_PREFIX, prefix: () => '- ', has: (rest) => /^[-*+]\s+(?!\[[ xX]\]\s)/.test(rest) },
    numberedList: { owned: LIST_PREFIX, prefix: (i) => `${i + 1}. `, has: (rest) => /^\d{1,9}[.)]\s+/.test(rest) },
    taskList: { owned: LIST_PREFIX, prefix: () => '- [ ] ', has: (rest) => /^[-*+]\s+\[[ xX]\]\s+/.test(rest) },
    quote: { owned: /^>\s?/, prefix: () => '> ', has: (rest) => /^>/.test(rest) },
  };
}

const LINE_FORMATS = lineFormats();

function toggleLines(view: EditorView, id: keyof typeof LINE_FORMATS): boolean {
  if (!editable(view)) return false;
  const format = LINE_FORMATS[id]!;
  const { state } = view;
  const lineNumbers = new Set<number>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    // A selection ending at the very start of a line does not include that line.
    const last = state.doc.lineAt(range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to).number;
    for (let n = first; n <= last; n++) lineNumbers.add(n);
  }
  const lines = [...lineNumbers].sort((a, b) => a - b).map((n) => state.doc.line(n));
  const prose = lines.filter((line) => !inCodeBlock(state, line.from));
  if (prose.length === 0) return true;
  const content = prose.filter((line) => line.text.trim() !== '');
  const targets = content.length > 0 ? content : prose;
  const indentOf = (text: string): number => text.length - text.trimStart().length;
  const allHave = targets.every((line) => format.has(line.text.slice(indentOf(line.text))));

  const changes: ChangeSpec[] = [];
  targets.forEach((line, index) => {
    const indent = indentOf(line.text);
    const rest = line.text.slice(indent);
    const owned = format.owned.exec(rest)?.[0] ?? '';
    changes.push({ from: line.from + indent, to: line.from + indent + owned.length, insert: allHave ? '' : format.prefix(index) });
    if (id.startsWith('heading') && owned) {
      // An ATX heading may carry closing hashes (`## Title ##`); they go with the opening ones.
      const closing = /\s+#+\s*$/.exec(rest.slice(owned.length));
      if (closing) changes.push({ from: line.to - closing[0].length, to: line.to });
    }
  });
  view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.format' });
  return true;
}

export const FORMAT_COMMANDS: readonly FormatCommand[] = [
  { id: 'bold', label: 'Bold', keys: 'Mod-b', run: (view) => toggleInline(view, '**') },
  { id: 'italic', label: 'Italic', keys: 'Mod-i', run: (view) => toggleInline(view, '*') },
  { id: 'underline', label: 'Underline', keys: 'Mod-u', run: (view) => toggleInline(view, '<u>', '</u>') },
  { id: 'strikethrough', label: 'Strikethrough', keys: 'Mod-Shift-x', run: (view) => toggleInline(view, '~~') },
  { id: 'code', label: 'Inline code', keys: 'Mod-`', run: toggleCode },
  { id: 'link', label: 'Link', keys: 'Mod-k', run: insertLink },
  { id: 'heading1', label: 'Heading 1', keys: 'Mod-Alt-1', run: (view) => toggleLines(view, 'heading1') },
  { id: 'heading2', label: 'Heading 2', keys: 'Mod-Alt-2', run: (view) => toggleLines(view, 'heading2') },
  { id: 'heading3', label: 'Heading 3', keys: 'Mod-Alt-3', run: (view) => toggleLines(view, 'heading3') },
  { id: 'heading4', label: 'Heading 4', keys: 'Mod-Alt-4', run: (view) => toggleLines(view, 'heading4') },
  { id: 'heading5', label: 'Heading 5', keys: 'Mod-Alt-5', run: (view) => toggleLines(view, 'heading5') },
  { id: 'heading6', label: 'Heading 6', keys: 'Mod-Alt-6', run: (view) => toggleLines(view, 'heading6') },
  { id: 'bulletList', label: 'Bulleted list', keys: 'Mod-Shift-8', run: (view) => toggleLines(view, 'bulletList') },
  { id: 'numberedList', label: 'Numbered list', keys: 'Mod-Shift-7', run: (view) => toggleLines(view, 'numberedList') },
  { id: 'taskList', label: 'Task list', keys: 'Mod-Shift-9', run: (view) => toggleLines(view, 'taskList') },
  { id: 'quote', label: 'Quote', keys: 'Mod-Shift-.', run: (view) => toggleLines(view, 'quote') },
];

/** Runs a formatting action on the view, e.g. from a toolbar button. Returns false if nothing ran. */
export function runFormat(view: EditorView, id: FormatId): boolean {
  const command = FORMAT_COMMANDS.find((c) => c.id === id);
  return command ? command.run(view) : false;
}

/** CodeMirror key bindings for every formatting command. */
export function formatKeymap(): KeyBinding[] {
  return FORMAT_COMMANDS.map((c) => ({ key: c.keys, run: c.run, preventDefault: true }));
}

/** Human-readable shortcut, e.g. `Ctrl+Shift+X` or `⌘⇧X`, for tooltips. */
export function shortcutLabel(keys: string, mac: boolean): string {
  const parts = keys.split(/-(?!$)/);
  const key = parts.pop()!.toUpperCase();
  const mods = parts.map((p) => {
    if (p === 'Mod') return mac ? '⌘' : 'Ctrl';
    if (p === 'Shift') return mac ? '⇧' : 'Shift';
    if (p === 'Alt') return mac ? '⌥' : 'Alt';
    return p;
  });
  return mac ? [...mods, key].join('') : [...mods, key].join('+');
}
