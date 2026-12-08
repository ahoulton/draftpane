import { EditorSelection, type ChangeSpec, type SelectionRange, type TransactionSpec } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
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

/** The syntax tree parsed up to `upto`, falling back to whatever is already parsed, so large documents never block or yield nothing. */
function treeUpTo(state: EditorView['state'], upto: number) {
  return ensureSyntaxTree(state, Math.min(state.doc.length, upto), 50) ?? syntaxTree(state);
}

const LINE_PREFIX = /^\s*(?:>\s?)*(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?(?:#{1,6}\s+)?/;

/** Whether a position sits inside a fenced or indented code block, whose text is literal. */
function inCodeBlock(state: EditorView['state'], pos: number): boolean {
  const tree = treeUpTo(state, pos + 1);
  for (let node = tree.resolveInner(pos, 1) as { name: string; parent: unknown } | null; node; node = node.parent as typeof node) {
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
  if (range.empty) return inCodeBlock(state, range.from) ? { changes: [], range } : apply(range.from, range.to);
  // A selection inside one paragraph is one range, so emphasis can span its line breaks (`**first\nsecond**`).
  const tree = treeUpTo(state, range.to + 1);
  for (let node = tree.resolveInner(range.from, 1) as { name: string; from: number; to: number; parent: unknown } | null; node; node = node.parent as typeof node) {
    if (node.name === 'Paragraph') {
      if (node.from <= range.from && range.to <= node.to) {
        const whole = trimRange(state, range);
        return whole.from < whole.to ? apply(whole.from, whole.to) : { changes: [], range };
      }
      break;
    }
  }
  const parts: { from: number; to: number }[] = [];
  const first = state.doc.lineAt(range.from).number;
  const last = state.doc.lineAt(range.to).number;
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    if (inCodeBlock(state, line.from)) continue;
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
 * Toggles a literal inline marker pair (underline, code) around each selection, or inserts an empty pair at a cursor.
 */
function toggleInline(view: EditorView, open: string, close: string = open): boolean {
  return runPerRange(view, (state, range) => perLine(state, range, (from, to) => {
    const inside = state.sliceDoc(from, to);
    const before = state.sliceDoc(Math.max(0, from - open.length * 4), from);
    const after = state.sliceDoc(to, to + close.length * 4);

    if (inside.startsWith(open) && inside.endsWith(close) && inside.length >= open.length + close.length) {
      return removeMarkers(from, to, open.length, true, close.length);
    }
    if (before.endsWith(open) && after.startsWith(close)) {
      return removeMarkers(from, to, open.length, false, close.length);
    }
    return addMarkers(from, to, open, close);
  }));
}

type SyntaxNode = NonNullable<ReturnType<ReturnType<typeof treeUpTo>['resolveInner']>>;

/**
 * Toggles emphasis, strong or strikethrough using the syntax tree: the enclosing node is found by the
 * parser, so `*` and `_` markers, nesting and `***x***` all work without counting characters.
 */
function toggleNode(view: EditorView, nodeName: 'Emphasis' | 'StrongEmphasis' | 'Strikethrough', open: string): boolean {
  const markName = nodeName === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark';
  return runPerRange(view, (state, range) => perLine(state, range, (from, to) => {
    const tree = treeUpTo(state, state.doc.lineAt(to).to + 2000);
    // Cursors and selections count when strictly inside the node's content, or when the selection covers it exactly.
    for (let node: SyntaxNode | null = tree.resolveInner(from, 1); node; node = node.parent) {
      if (node.name !== nodeName || node.from > from || node.to < to) continue;
      const marks: { from: number; to: number }[] = [];
      for (let child = node.firstChild; child; child = child.nextSibling) if (child.name === markName) marks.push({ from: child.from, to: child.to });
      if (marks.length < 2) continue;
      const first = marks[0]!;
      const last = marks[marks.length - 1]!;
      // A selection covering only part of the content splits the node (`**w**or**d**`); a cursor or a full cover unwraps it.
      // Nested markers (`***x***`) count as part of the markup, not as text that would lose its formatting.
      const text = (a: number, b: number): boolean => /[^*_~]/.test(state.sliceDoc(a, b));
      const keepLeft = from !== to && text(first.to, from);
      const keepRight = from !== to && text(to, last.from);
      const edits: ChangeSpec[] = [
        keepLeft ? { from, insert: state.sliceDoc(last.from, last.to) } : { from: first.from, to: first.to },
        keepRight ? { from: to, insert: state.sliceDoc(first.from, first.to) } : { from: last.from, to: last.to },
      ];
      const set = state.changes(edits);
      return { changes: set, range: EditorSelection.range(set.mapPos(from, 1), set.mapPos(to, -1)) };
    }
    if (from === to) {
      // An empty pair like `****` is not parsed as emphasis, so recognise it literally around the cursor.
      const before = state.sliceDoc(Math.max(0, from - open.length), from);
      const after = state.sliceDoc(to, to + open.length);
      if (before === open && after === open) return removeMarkers(from, to, open.length, false);
    }
    return addMarkers(from, to, open, open);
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

/** Backslash-escapes `[` and `]` that have no partner, since they would end or extend the link label early. */
function escapeBrackets(text: string): string {
  const open: number[] = [];
  const escape = new Set<number>();
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '[') open.push(i);
    else if (text[i] === ']') {
      if (open.length > 0) open.pop();
      else escape.add(i);
    }
  }
  for (const i of open) escape.add(i);
  let out = '';
  for (let i = 0; i < text.length; i++) out += (escape.has(i) ? '\\' : '') + text[i];
  return out;
}

const URL_LIKE = /^(?:https?:\/\/|mailto:)\S+$/i;

/** The inline `[label](url)` link containing the selection (strictly inside it for a cursor), found from the syntax tree. */
function enclosingLink(state: EditorView['state'], range: SelectionRange): { from: number; to: number; label: string } | null {
  // Parse only as far as the end of the selection's line plus some slack, not through the end of the document.
  const tree = treeUpTo(state, state.doc.lineAt(range.to).to + 2000);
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
      // Parentheses or angle brackets would end the destination early, so wrap it in <…>.
      const dest = /[()<>]/.test(text) ? `<${text.replace(/[<>]/g, encodeURIComponent)}>` : text;
      return { changes: { from, to, insert: `[](${dest})` }, range: EditorSelection.cursor(from + 1) };
    }
    const insert = `[${escapeBrackets(text)}]()`;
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

/** Length of the blockquote and list markers before a heading, so `> ## Title` is recognised as a heading. */
function containerLength(text: string, heading: boolean): number {
  if (!heading) return 0;
  const lead = text.length - text.trimStart().length;
  return /^(?:>\s?|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)*/.exec(text.slice(lead))![0].length;
}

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

  // A setext heading (`Title` over `===`) is one heading: its underline goes when the level changes or toggles off.
  const level = id.startsWith('heading') ? Number(id.slice(-1)) : 0;
  const setext = new Map<number, { level: number; underline: { from: number; to: number } }>();
  const covered = new Set<number>();
  if (level > 0) {
    const tree = treeUpTo(state, targets.reduce((max, line) => Math.max(max, line.to), 0) + 1);
    for (const line of targets) {
      for (let node = tree.resolveInner(line.from + indentOf(line.text) + containerLength(line.text, true), 1) as ReturnType<typeof tree.resolveInner> | null; node; node = node.parent) {
        const m = /^SetextHeading([12])$/.exec(node.name);
        if (!m) continue;
        const first = state.doc.lineAt(node.from);
        const underline = state.doc.lineAt(node.to);
        // Inside a blockquote or list item the prefix would land before the container marker, so leave it alone.
        let nested = false;
        for (let up = node.parent; up; up = up.parent) if (up.name === 'Blockquote' || up.name === 'ListItem') nested = true;
        if (!nested && !setext.has(first.number)) setext.set(first.number, { level: Number(m[1]), underline: { from: underline.from - 1, to: underline.to } });
        for (let n = first.number; n <= underline.number; n++) covered.add(n);
        break;
      }
    }
  }
  const heads = targets.filter((line) => setext.has(line.number) || !covered.has(line.number));
  const allHave = heads.every((line) => {
    const info = setext.get(line.number);
    return info ? info.level === level : format.has(line.text.slice(indentOf(line.text) + containerLength(line.text, level > 0)));
  });

  const changes: ChangeSpec[] = [];
  heads.forEach((line, index) => {
    const info = setext.get(line.number);
    if (info) {
      changes.push({ from: info.underline.from, to: info.underline.to });
      if (!allHave) changes.push({ from: line.from + indentOf(line.text), insert: format.prefix(index) });
      return;
    }
    const indent = indentOf(line.text) + containerLength(line.text, level > 0);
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
  { id: 'bold', label: 'Bold', keys: 'Mod-b', run: (view) => toggleNode(view, 'StrongEmphasis', '**') },
  { id: 'italic', label: 'Italic', keys: 'Mod-i', run: (view) => toggleNode(view, 'Emphasis', '*') },
  { id: 'underline', label: 'Underline', keys: 'Mod-u', run: (view) => toggleInline(view, '<u>', '</u>') },
  { id: 'strikethrough', label: 'Strikethrough', keys: 'Mod-Shift-x', run: (view) => toggleNode(view, 'Strikethrough', '~~') },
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
