import { EditorSelection, type ChangeSpec, type SelectionRange, type TransactionSpec } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorView, type KeyBinding } from '@codemirror/view';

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

type State = EditorView['state'];
type Result = { changes: ChangeSpec; range: SelectionRange };

/*
 * Design rule: a command either does exactly the right thing or leaves the document untouched.
 * Anything not listed as supported below is a deliberate no-op (the shortcut is still consumed),
 * so Markdown corner cases can never produce broken markup.
 *
 * Inline formatting (bold, italic, underline, strikethrough, code, link) supports a cursor or a
 * selection inside plain paragraph or heading text, within one line or within one paragraph.
 * It does nothing in code blocks, tables, HTML, inside code spans, links' URLs or images, or
 * across blocks.
 *
 * Line formatting (headings, lists, quote) supports paragraph, ATX heading and blank lines. It does
 * nothing on code blocks, setext headings, tables, rules or HTML, and nothing when the lines
 * already carry a conflicting prefix (for example a heading on a list item).
 */

function editable(view: EditorView): boolean {
  return !view.state.readOnly;
}

function noop(range: SelectionRange): Result {
  return { changes: [], range };
}

/** Lets only the first of several cursors in the same syntax node edit it, so their edits never overlap. */
type Claim = (key: string) => boolean;

function runPerRange(view: EditorView, fn: (state: State, range: SelectionRange, claim: Claim) => Result): boolean {
  if (!editable(view)) return false;
  const claimed = new Set<string>();
  const claim: Claim = (key) => (claimed.has(key) ? false : (claimed.add(key), true));
  const spec: TransactionSpec = {
    ...view.state.changeByRange((range) => fn(view.state, range, claim)),
    scrollIntoView: true,
    userEvent: 'input.format',
  };
  view.dispatch(spec);
  return true;
}

type TreeNode = NonNullable<ReturnType<ReturnType<typeof treeUpTo>['resolveInner']>>;

/** The syntax tree parsed up to `upto`, falling back to whatever is already parsed, so large documents never block or yield nothing. */
function treeUpTo(state: State, upto: number) {
  return ensureSyntaxTree(state, Math.min(state.doc.length, upto), 50) ?? syntaxTree(state);
}

function ancestors(state: State, pos: number, side: -1 | 1): TreeNode[] {
  const out: TreeNode[] = [];
  for (let node: TreeNode | null = treeUpTo(state, pos + 1).resolveInner(pos, side); node; node = node.parent) out.push(node);
  return out;
}

/** Nodes whose text is literal or structural, so inline markers must not be inserted inside them. */
/** Block-level nodes that are not plain paragraphs or ATX headings; commands leave them alone. */
const BLOCK_BLOCKERS = new Set([
  'FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock', 'Table', 'TableHeader', 'TableRow', 'TableCell', 'HorizontalRule',
  'SetextHeading1', 'SetextHeading2', 'LinkReference', 'ProcessingInstructionBlock',
]);
/** Blocks made of plain inline text: paragraphs, ATX headings and task list items. */
const TEXT_BLOCK = /^(?:Paragraph|Task|ATXHeading[1-6])$/;
const INLINE_BLOCKERS = new Set([
  ...BLOCK_BLOCKERS, 'InlineCode', 'CodeText', 'CodeMark', 'URL', 'LinkTitle', 'LinkLabel', 'Image', 'Autolink', 'HTMLTag', 'Comment', 'Escape', 'Entity',
]);

/** Whether `pos` is inside a code block, code span, HTML block or comment, where text is literal and must never be edited. */
function inCodeLike(state: State, pos: number): boolean {
  const literal = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'HTMLBlock', 'CommentBlock', 'Comment']);
  return [-1, 1].some((side) => ancestors(state, pos, side as -1 | 1).some((node) => literal.has(node.name)));
}

/** Whether an inline marker may be inserted at `pos`: plain paragraph or ATX heading text only. */
function inlineSafeAt(state: State, pos: number, side: -1 | 1, allowTags = false): boolean {
  const chain = ancestors(state, pos, side);
  // A bare URL is plain text; the URL of a link or image is not.
  const blocked = (node: TreeNode): boolean => (node.name === 'URL' ? ['Link', 'Image', 'LinkReference'].includes(node.parent?.name ?? '') : INLINE_BLOCKERS.has(node.name) && !(allowTags && node.name === 'HTMLTag'));
  if (chain.some(blocked)) return false;
  return chain.some((node) => TEXT_BLOCK.test(node.name));
}

/** Trims whitespace from a non-empty range so `** word **` is never produced. */
function trimRange(state: State, range: SelectionRange): { from: number; to: number } {
  const text = state.sliceDoc(range.from, range.to);
  const lead = text.length - text.trimStart().length;
  return { from: range.from + lead, to: range.to - (text.length - text.trimEnd().length) };
}

/**
 * Resolves the range an inline command may act on, or null for a no-op: a cursor, or a selection
 * within a single line or a single paragraph, in plain text.
 */
function inlineTarget(state: State, range: SelectionRange, allowTags = false): { from: number; to: number } | null {
  if (range.empty) {
    const line = state.doc.lineAt(range.from);
    // A blank line has no paragraph yet; it is fine unless it sits inside a code block or similar.
    if (line.text.trim() === '') return lineSupported(state, line) ? { from: range.from, to: range.to } : null;
    return inlineSafeAt(state, range.from, -1, allowTags) || inlineSafeAt(state, range.from, 1, allowTags) ? { from: range.from, to: range.to } : null;
  }
  const { from, to } = trimRange(state, range);
  if (from >= to) return null;
  if (!inlineSafeAt(state, from, 1, allowTags) || !inlineSafeAt(state, to, -1, allowTags)) return null;
  if (state.doc.lineAt(from).number !== state.doc.lineAt(to).number) {
    // Across lines, both ends must be in the same paragraph.
    const a = ancestors(state, from, 1).find((node) => node.name === 'Paragraph');
    if (!a || a.from > from || a.to < to) return null;
  }
  return { from, to };
}

function addMarkers(from: number, to: number, open: string, close: string): Result {
  return {
    changes: [
      { from, insert: open },
      { from: to, insert: close },
    ],
    // An empty selection puts the cursor between the markers; otherwise keep the text selected.
    range: from === to ? EditorSelection.cursor(from + open.length) : EditorSelection.range(from + open.length, to + open.length),
  };
}

function removeMarkers(from: number, to: number, openLen: number, inside: boolean, closeLen: number = openLen): Result {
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

/** Toggles a literal marker pair (underline) around the target, or inserts an empty pair at a cursor. */
function toggleLiteral(view: EditorView, open: string, close: string): boolean {
  return runPerRange(view, (state, range, claim) => {
    // A cursor or selection between an opening and closing tag in the same paragraph removes both tags.
    const block = ancestors(state, range.from, 1).find((node) => TEXT_BLOCK.test(node.name));
    if (block && block.from <= range.from && range.to <= block.to) {
      // Match tags case-insensitively in the original text, so offsets stay valid for any characters around them.
      const text = state.sliceDoc(block.from, block.to);
      const find = (tag: string): number[] => [...text.matchAll(new RegExp(tag.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'gi'))].map((m) => m.index);
      const opens = find(open);
      const closes = find(close);
      const start = range.from - block.from;
      const end = range.to - block.from;
      const o = Math.max(-1, ...opens.filter((i) => i + open.length <= start));
      const c = Math.min(Infinity, ...closes.filter((i) => i >= end));
      if (
        o >= 0 && Number.isFinite(c) &&
        !opens.some((i) => i > o && i < c) && !closes.some((i) => i > o && i < c) &&
        inlineSafeAt(state, block.from + o, 1, true) && inlineSafeAt(state, block.from + c, 1, true)
      ) {
        if (!claim(`Tags:${block.from + o}`)) return noop(range);
        const set = state.changes([
          { from: block.from + o, to: block.from + o + open.length },
          { from: block.from + c, to: block.from + c + close.length },
        ]);
        return { changes: set, range: EditorSelection.range(set.mapPos(range.from, 1), set.mapPos(range.to, -1)) };
      }
    }
    if (range.empty && !inCodeLike(state, range.from) && state.sliceDoc(Math.max(0, range.from - open.length), range.from) === open && state.sliceDoc(range.from, range.from + close.length) === close) {
      return removeMarkers(range.from, range.to, open.length, false, close.length);
    }
    // Removing existing tags may touch HTML tags; adding new ones never may.
    const existing = inCodeLike(state, range.from) ? null : inlineTarget(state, range, true);
    if (existing) {
      const inside = state.sliceDoc(existing.from, existing.to);
      if (inside.length >= open.length + close.length && inside.startsWith(open) && inside.endsWith(close)) {
        return removeMarkers(existing.from, existing.to, open.length, true, close.length);
      }
      if (state.sliceDoc(Math.max(0, existing.from - open.length), existing.from) === open && state.sliceDoc(existing.to, existing.to + close.length) === close) {
        return removeMarkers(existing.from, existing.to, open.length, false, close.length);
      }
    }
    const target = inlineTarget(state, range);
    return target ? addMarkers(target.from, target.to, open, close) : noop(range);
  });
}

/**
 * Toggles emphasis, strong or strikethrough from the syntax tree: the enclosing node is found by the
 * parser, so `*` and `_` markers, nesting and `***x***` work without counting characters.
 */
function toggleNode(view: EditorView, nodeName: 'Emphasis' | 'StrongEmphasis' | 'Strikethrough', open: string): boolean {
  const markName = nodeName === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark';
  return runPerRange(view, (state, range, claim) => {
    // An empty pair like `****` parses as a rule, not emphasis, so a cursor between the markers is recognised literally first.
    if (range.empty && !inCodeLike(state, range.from) && state.sliceDoc(Math.max(0, range.from - open.length), range.from) === open && state.sliceDoc(range.from, range.from + open.length) === open) {
      return removeMarkers(range.from, range.to, open.length, false);
    }
    const target = inlineTarget(state, range);
    if (!target) return noop(range);
    const { from, to } = target;
    for (const node of ancestors(state, from, 1)) {
      if (node.name !== nodeName || node.from > from || node.to < to) continue;
      const marks: { from: number; to: number }[] = [];
      for (let child = node.firstChild; child; child = child.nextSibling) if (child.name === markName) marks.push({ from: child.from, to: child.to });
      if (marks.length < 2) continue;
      if (!claim(`${nodeName}:${node.from}`)) return noop(range);
      const first = marks[0]!;
      const last = marks[marks.length - 1]!;
      // A selection covering only part of the content splits the node (`**w**or**d**`); a cursor or a full cover unwraps it.
      // Nested markers (`***x***`) count as markup, not as text that would lose its formatting.
      const text = (a: number, b: number): boolean => /[^*_~]/.test(state.sliceDoc(a, b));
      const keepLeft = from !== to && text(first.to, from);
      const keepRight = from !== to && text(to, last.from);
      const set = state.changes([
        keepLeft ? { from, insert: state.sliceDoc(last.from, last.to) } : { from: first.from, to: first.to },
        keepRight ? { from: to, insert: state.sliceDoc(first.from, first.to) } : { from: last.from, to: last.to },
      ]);
      return { changes: set, range: EditorSelection.range(set.mapPos(from, 1), set.mapPos(to, -1)) };
    }
    // Literal marker characters in the text would pair with the new markers unpredictably. Characters the parser
    // reports as existing emphasis or strikethrough markers are markup, not text, and are ignored.
    const markup = new Set<number>();
    treeUpTo(state, to + 1).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name === 'EmphasisMark' || node.name === 'StrikethroughMark') for (let i = node.from; i < node.to; i++) markup.add(i);
      },
    });
    for (let i = from; i < to; i++) if (state.sliceDoc(i, i + 1) === open[0] && !markup.has(i)) return noop(range);
    return addMarkers(from, to, open, open);
  });
}

function maxRun(text: string): number {
  let max = 0;
  for (const m of text.matchAll(/`+/g)) max = Math.max(max, m[0].length);
  return max;
}

/**
 * Toggles an inline code span. The delimiter is one backtick longer than the longest run in the
 * text, and content that starts or ends with a backtick is padded with a space, as CommonMark requires.
 * Unlike the other inline commands it may also act inside an existing code span, to remove it.
 */
function toggleCode(view: EditorView): boolean {
  return runPerRange(view, (state, range, claim) => {
    // A cursor or selection inside an existing code span removes that span.
    for (const node of ancestors(state, range.from, 1)) {
      if (node.name !== 'InlineCode' || node.from > range.from || node.to < range.to) continue;
      const marks: { from: number; to: number }[] = [];
      for (let child = node.firstChild; child; child = child.nextSibling) if (child.name === 'CodeMark') marks.push({ from: child.from, to: child.to });
      if (marks.length !== 2) return noop(range);
      if (!claim(`InlineCode:${node.from}`)) return noop(range);
      const [open, close] = marks as [{ from: number; to: number }, { from: number; to: number }];
      const content = state.sliceDoc(open.to, close.from);
      // CommonMark drops one space on each side when both are present and the content is not all spaces.
      const padded = content.length > 1 && content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '';
      const set = state.changes([
        { from: open.from, to: open.to + (padded ? 1 : 0) },
        { from: close.from - (padded ? 1 : 0), to: close.to },
      ]);
      return { changes: set, range: EditorSelection.range(set.mapPos(range.from, 1), set.mapPos(range.to, -1)) };
    }
    if (range.empty && !inCodeLike(state, range.from)) {
      // An empty pair of equal backtick runs around the cursor is removed literally.
      const open = /(`+)$/.exec(state.sliceDoc(Math.max(0, range.from - 64), range.from));
      const close = /^(`+)/.exec(state.sliceDoc(range.from, range.from + 64));
      if (open && close && open[1]!.length === close[1]!.length) return removeMarkers(range.from, range.to, open[1]!.length, false);
    }
    const target = inlineTarget(state, range);
    if (!target) return noop(range);
    const inside = state.sliceDoc(target.from, target.to);
    // A backtick right outside the selection would merge with the new delimiter into a longer run.
    if (state.sliceDoc(Math.max(0, target.from - 1), target.from) === '`' || state.sliceDoc(target.to, target.to + 1) === '`') return noop(range);
    const delimiter = '`'.repeat(maxRun(inside) + 1);
    const pad = inside.startsWith('`') || inside.endsWith('`') ? ' ' : '';
    return addMarkers(target.from, target.to, delimiter + pad, pad + delimiter);
  });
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
function enclosingLink(state: State, range: SelectionRange): { from: number; to: number; label: string } | null {
  const tree = treeUpTo(state, state.doc.lineAt(range.to).to + 2000);
  for (let node = tree.resolveInner(range.from, 1); node; node = node.parent as typeof node) {
    if (node.name !== 'Link') continue;
    const inside = range.empty ? range.from > node.from && range.to < node.to : range.from >= node.from && range.to <= node.to;
    const marks: { from: number; to: number }[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) if (child.name === 'LinkMark') marks.push(child);
    // Four marks means `[…](…)`; reference links like `[a][b]` are left alone.
    if (inside && marks.length === 4 && state.sliceDoc(marks[2]!.from, marks[2]!.to) === '(') {
      return { from: node.from, to: node.to, label: state.sliceDoc(marks[0]!.to, marks[1]!.from) };
    }
  }
  return null;
}

function insertLink(view: EditorView): boolean {
  return runPerRange(view, (state, range, claim) => {
    const link = enclosingLink(state, range);
    if (link) {
      if (!claim(`Link:${link.from}`)) return noop(range);
      return { changes: { from: link.from, to: link.to, insert: link.label }, range: EditorSelection.range(link.from, link.from + link.label.length) };
    }
    const target = inlineTarget(state, range);
    if (!target) return noop(range);
    const { from, to } = target;
    const text = state.sliceDoc(from, to);
    if (URL_LIKE.test(text)) {
      // A selected URL becomes the target; parentheses or angle brackets would end it early, so wrap it in <…>.
      const dest = /[()<>]/.test(text) ? `<${text.replace(/[<>]/g, encodeURIComponent)}>` : text;
      return { changes: { from, to, insert: `[](${dest})` }, range: EditorSelection.cursor(from + 1) };
    }
    // A trailing odd backslash would escape the closing bracket.
    if ((/\\+$/.exec(text)?.[0].length ?? 0) % 2 === 1) return noop(range);
    const insert = `[${escapeBrackets(text)}]()`;
    // The cursor goes between the parentheses so the URL can be typed straight away.
    return { changes: { from, to, insert }, range: EditorSelection.cursor(from + insert.length - 1) };
  });
}

interface LineFormat {
  /** Matches the prefix this format owns, after indentation. */
  owned: RegExp;
  /** Prefixes this format cannot be combined with; a line carrying one is left alone. */
  conflicts: RegExp;
  /** Builds the prefix for the n-th (0-based) line; `blank` is true for an empty line. */
  prefix: (index: number, blank: boolean) => string;
  /** Whether a line already carries exactly this format (used to toggle it off). */
  has: (rest: string) => boolean;
}

const LIST_PREFIX = /^(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d{1,9}[.)]\s+)/;
const CONTAINER = /^(?:>|[-*+]\s|\d{1,9}[.)]\s)/;
const HEADING_OR_QUOTE = /^(?:>|#{1,6}\s)/;

function lineFormat(id: string): LineFormat {
  const heading = (level: number): LineFormat => ({
    owned: /^#{1,6}(?:\s+|$)/,
    conflicts: CONTAINER,
    prefix: () => `${'#'.repeat(level)} `,
    has: (rest) => new RegExp(`^#{${level}}(?:\\s+|$)`).test(rest),
  });
  switch (id) {
    case 'bulletList':
      return { owned: LIST_PREFIX, conflicts: HEADING_OR_QUOTE, prefix: () => '- ', has: (rest) => /^[-*+]\s+(?!\[[ xX]\]\s)/.test(rest) };
    case 'numberedList':
      return { owned: LIST_PREFIX, conflicts: HEADING_OR_QUOTE, prefix: (i) => `${i + 1}. `, has: (rest) => /^\d{1,9}[.)]\s+/.test(rest) };
    case 'taskList':
      return { owned: LIST_PREFIX, conflicts: HEADING_OR_QUOTE, prefix: () => '- [ ] ', has: (rest) => /^[-*+]\s+\[[ xX]\]\s+/.test(rest) };
    case 'quote':
      return { owned: /^>\s?/, conflicts: /(?!)/, prefix: (_i, blank) => (blank ? '>' : '> '), has: (rest) => rest.startsWith('>') };
    default:
      return heading(Number(id.slice(-1)));
  }
}

/** Whether a line is a plain paragraph line, an ATX heading line, or blank, the only lines line formatting touches. */
function lineSupported(state: State, line: { from: number; to: number; text: string }): boolean {
  // Blank lines and lines holding only quote markers carry no text.
  if (/^\s*(?:>\s*)*$/.test(line.text)) return !ancestors(state, line.from, 1).some((node) => BLOCK_BLOCKERS.has(node.name));
  for (const node of ancestors(state, line.to, -1)) {
    if (TEXT_BLOCK.test(node.name)) return true;
    if (BLOCK_BLOCKERS.has(node.name)) return false;
  }
  return false;
}

function toggleLines(view: EditorView, id: FormatId): boolean {
  if (!editable(view)) return false;
  const format = lineFormat(id);
  const { state } = view;
  const lineNumbers = new Set<number>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    // A selection ending at the very start of a line does not include that line.
    const last = state.doc.lineAt(range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to).number;
    for (let n = first; n <= last; n++) lineNumbers.add(n);
  }
  const lines = [...lineNumbers].sort((a, b) => a - b).map((n) => state.doc.line(n));
  const content = lines.filter((line) => line.text.trim() !== '');
  // A quote spanning blank lines stays one quote, so the blank lines between its text lines are quoted too.
  const targets = id === 'quote' && content.length > 1 ? lines.slice(lines.indexOf(content[0]!), lines.indexOf(content[content.length - 1]!) + 1) : content.length > 0 ? content : lines;
  const indentOf = (text: string): number => text.length - text.trimStart().length;
  const restOf = (text: string): string => text.slice(indentOf(text));

  // All or nothing: one unsupported line leaves the whole selection untouched.
  if (!targets.every((line) => lineSupported(state, line))) return true;
  if (!targets.every((line) => !format.conflicts.test(restOf(line.text)) || format.has(restOf(line.text)))) return true;

  const allHave = targets.every((line) => format.has(restOf(line.text)));
  const changes: ChangeSpec[] = [];
  targets.forEach((line, index) => {
    const indent = indentOf(line.text);
    const rest = line.text.slice(indent);
    const owned = format.owned.exec(rest)?.[0] ?? '';
    changes.push({ from: line.from + indent, to: line.from + indent + owned.length, insert: allHave ? '' : format.prefix(index, targets.length > 1 && rest.trim() === '') });
    if (id.startsWith('heading') && owned) {
      // An ATX heading may carry closing hashes (`## Title ##`); they go with the opening ones.
      const closing = /(?:^|\s+)#+\s*$/.exec(rest.slice(owned.length));
      if (closing) changes.push({ from: line.to - closing[0].length, to: line.to });
    }
  });
  view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.format' });
  return true;
}

export const FORMAT_COMMANDS: readonly FormatCommand[] = [
  { id: 'bold', label: 'Bold', keys: 'Mod-b', run: (view) => toggleNode(view, 'StrongEmphasis', '**') },
  { id: 'italic', label: 'Italic', keys: 'Mod-i', run: (view) => toggleNode(view, 'Emphasis', '*') },
  { id: 'underline', label: 'Underline', keys: 'Mod-u', run: (view) => toggleLiteral(view, '<u>', '</u>') },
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

// ── Smart lists and link paste ────────────────────────────────────────────────
//
// Same rule as the commands above, but these fall through (return false) rather than no-op, so
// Enter, Tab and paste keep their normal behaviour everywhere they do not apply.

/** A list item line: indent, marker, spacing, optional task box, content. */
const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)(\[[ xX]\][ \t]+|\[[ xX]\]$)?(.*)$/;

interface ListLine {
  indent: string;
  marker: string;
  spacing: string;
  task: string;
  content: string;
}

/** The line's list item parts when the parser agrees it starts a list item that holds plain text. */
function listLine(state: State, line: { from: number; to: number; text: string }): ListLine | null {
  const m = LIST_ITEM.exec(line.text);
  if (!m) return null;
  const [, indent = '', marker = '', spacing = '', task = '', content = ''] = m;
  const item = ancestors(state, line.from + indent.length, 1).find((node) => node.name === 'ListItem');
  if (item?.from !== line.from + indent.length) return null;
  if (content.trim() !== '' && !lineSupported(state, line)) return null;
  return { indent, marker, spacing, task, content };
}

function nextMarker(marker: string): string {
  const ordered = /^(\d+)([.)])$/.exec(marker);
  return ordered ? `${Number(ordered[1]) + 1}${ordered[2]}` : marker;
}

/**
 * Enter at the end of a tight list item starts the next item (`n+1.` for numbered, an unticked
 * box for tasks); Enter on an empty item removes its marker, leaving the list. Anything else
 * (a loose list, the cursor mid-line, several cursors, code) is left to the default Enter.
 */
export function continueList(view: EditorView): boolean {
  const { state } = view;
  if (!editable(view) || state.selection.ranges.length !== 1) return false;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.head);
  if (!range.empty || range.head !== line.to) return false;
  const item = listLine(state, line);
  if (!item) return false;
  if (item.content.trim() === '') {
    view.dispatch({ changes: { from: line.from, to: line.to }, selection: { anchor: line.from }, scrollIntoView: true, userEvent: 'delete' });
    return true;
  }
  const list = ancestors(state, line.from + item.indent.length, 1).find((node) => node.name === 'BulletList' || node.name === 'OrderedList');
  // Loose lists (blank lines between items) separate items with a blank line; not handled here.
  if (!list || /\n[ \t]*\n/.test(state.sliceDoc(list.from, list.to))) return false;
  // The item's text must end here: a lazy continuation line below would move into the new item.
  const text = ancestors(state, line.to, -1).find((node) => TEXT_BLOCK.test(node.name));
  if (!text || text.to !== line.to) return false;
  const insert = `\n${item.indent}${nextMarker(item.marker)}${item.spacing || ' '}${item.task ? '[ ] ' : ''}`;
  view.dispatch({ changes: { from: range.head, insert }, selection: { anchor: range.head + insert.length }, scrollIntoView: true, userEvent: 'input' });
  return true;
}

/** The selected lines, each once, in order. */
function selectedLines(state: State): { from: number; to: number; text: string }[] {
  const numbers = new Set<number>();
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to).number;
    for (let n = state.doc.lineAt(range.from).number; n <= last; n++) numbers.add(n);
  }
  return [...numbers].sort((a, b) => a - b).map((n) => state.doc.line(n));
}

/**
 * The indent of the nearest earlier item in the same list with an indent below (`deeper` false)
 * or equal to (`deeper` true) `indent`, with its marker width; null if there is none.
 */
function previousItem(state: State, lineNumber: number, indent: number, deeper: boolean): { indent: number; width: number } | null {
  for (let n = lineNumber - 1; n >= 1; n--) {
    const line = state.doc.line(n);
    if (line.text.trim() === '') return null;
    const m = LIST_ITEM.exec(line.text);
    if (!m) continue;
    const own = m[1]!.length;
    if (deeper ? own <= indent : own < indent) return { indent: own, width: m[2]!.length + Math.max(1, m[3]!.length) };
  }
  return null;
}

/**
 * Tab on list item lines nests them under the item above (indenting by that item's marker
 * width, so the parser sees a child); Shift-Tab moves them back to their parent's level. Lines
 * that are not all list items return false, so Tab still moves focus out of the editor.
 */
function shiftListItems(view: EditorView, direction: 1 | -1): boolean {
  const { state } = view;
  if (!editable(view)) return false;
  const lines = selectedLines(state);
  const items = lines.map((line) => listLine(state, line));
  if (items.some((item) => item === null)) return false;
  const changes: ChangeSpec[] = [];
  lines.forEach((line, index) => {
    const indent = items[index]!.indent.length;
    const number = state.doc.lineAt(line.from).number;
    if (direction === 1) {
      const above = previousItem(state, number, indent, true);
      const width = above && above.indent === indent ? above.width : items[index]!.marker.length + Math.max(1, items[index]!.spacing.length);
      changes.push({ from: line.from, insert: ' '.repeat(width) });
    } else if (indent > 0) {
      const parent = previousItem(state, number, indent, false);
      changes.push({ from: line.from, to: line.from + indent - (parent?.indent ?? 0) });
    }
  });
  if (changes.length === 0) return false;
  view.dispatch({ changes, scrollIntoView: true, userEvent: direction === 1 ? 'input.indent' : 'delete.dedent' });
  return true;
}

export const indentListItem = (view: EditorView): boolean => shiftListItems(view, 1);
export const outdentListItem = (view: EditorView): boolean => shiftListItems(view, -1);

/** Key bindings for smart lists: Enter continues, Tab and Shift-Tab nest. Shift-Enter stays a plain newline. */
export function smartListKeymap(): KeyBinding[] {
  return [
    { key: 'Enter', run: continueList },
    { key: 'Tab', run: indentListItem, shift: outdentListItem },
  ];
}

/**
 * Pasting a URL over selected plain text links it (`[text](url)`), as Mod-k would with the URL
 * typed in. Returns false, leaving the paste alone, for anything else.
 */
export function pasteLink(view: EditorView, pasted: string): boolean {
  const { state } = view;
  const url = pasted.trim();
  const range = state.selection.main;
  if (!editable(view) || state.selection.ranges.length !== 1 || range.empty || !URL_LIKE.test(url)) return false;
  const target = inlineTarget(state, range);
  if (!target || enclosingLink(state, range)) return false;
  const text = state.sliceDoc(target.from, target.to);
  if (URL_LIKE.test(text) || (/\\+$/.exec(text)?.[0].length ?? 0) % 2 === 1) return false;
  const dest = /[()<>]/.test(url) ? `<${url.replace(/[<>]/g, encodeURIComponent)}>` : url;
  const insert = `[${escapeBrackets(text)}](${dest})`;
  view.dispatch({ changes: { from: target.from, to: target.to, insert }, selection: { anchor: target.from + insert.length }, scrollIntoView: true, userEvent: 'input.paste' });
  return true;
}

/** Runs a formatting action on the view, e.g. from a toolbar button. Returns false if nothing ran. */
export function runFormat(view: EditorView, id: FormatId): boolean {
  const command = FORMAT_COMMANDS.find((c) => c.id === id);
  return command ? command.run(view) : false;
}

/**
 * CodeMirror key bindings for every formatting command. A shortcut that changes nothing (bold in
 * a code block, say) still consumes the key, so it tells screen readers why instead.
 */
export function formatKeymap(): KeyBinding[] {
  return FORMAT_COMMANDS.map((c) => ({
    key: c.keys,
    run: (view: EditorView) => {
      const before = view.state.doc;
      if (!c.run(view)) return false;
      if (view.state.doc === before) view.dispatch({ effects: EditorView.announce.of(`${c.label} isn’t available here`) });
      return true;
    },
    preventDefault: true,
  }));
}

/** Human-readable shortcut, e.g. `Ctrl+Shift+X`, `⌘⇧X` or `Shift+Tab`, for tooltips. */
export function shortcutLabel(keys: string, mac: boolean): string {
  const parts = keys.split(/-(?!$)/);
  const last = parts.pop()!;
  // Letters show in capitals; named keys (Enter, Tab, F3) keep their names.
  const key = last.length === 1 ? last.toUpperCase() : last;
  const mods = parts.map((p) => {
    if (p === 'Mod') return mac ? '⌘' : 'Ctrl';
    if (p === 'Shift') return mac ? '⇧' : 'Shift';
    if (p === 'Alt') return mac ? '⌥' : 'Alt';
    return p;
  });
  return mac ? [...mods, key].join('') : [...mods, key].join('+');
}

/** The `aria-keyshortcuts` value for a CodeMirror key spec, e.g. `Control+Shift+X` (`Meta` for `Mod` on macOS). */
export function ariaShortcut(keys: string, mac: boolean): string {
  const parts = keys.split(/-(?!$)/);
  const last = parts.pop()!;
  const key = last.length === 1 ? last.toUpperCase() : last;
  const mods = parts.map((p) => (p === 'Mod' ? (mac ? 'Meta' : 'Control') : p));
  return [...mods, key].join('+');
}

export interface FormatState {
  /** Running the command would change the document here. */
  available: boolean;
  /** The format is already applied here, so running the command removes it. */
  active: boolean;
}

/**
 * What `id` would do at the current selection, found by running the command against a probe
 * that only records the transaction, so it shares every guard with the real command.
 * Unavailable means the command would be a no-op; active means it would only remove markup
 * (or, for a link, unwrap it back to its label).
 */
export function formatState(state: State, id: FormatId): FormatState {
  const command = FORMAT_COMMANDS.find((c) => c.id === id);
  const captured: { spec?: TransactionSpec } = {};
  const probe = { state, dispatch: (spec: TransactionSpec) => void (captured.spec = spec) } as unknown as EditorView;
  if (!command?.run(probe) || !captured.spec?.changes) return { available: false, active: false };
  const changes = state.changes(captured.spec.changes);
  if (changes.empty) return { available: false, active: false };
  let inserts = false;
  changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
    if (inserted.length > 0) inserts = true;
  });
  return { available: true, active: !inserts || (id === 'link' && changes.newLength < changes.length) };
}
