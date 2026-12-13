import MarkdownIt, { type StateBlock, type StateCore, type StateInline, type Token } from 'markdown-it';
import deflist from 'markdown-it-deflist';
import DOMPurify from 'dompurify';
import { markMath } from './math-mark';

type Katex = (typeof import('katex'))['default'];

/**
 * KaTeX is most of the bundle, so it is fetched only once a document actually contains math.
 * A failed load is forgotten so the next render can retry (e.g. after coming back online).
 */
let katex: Katex | null = null;
let katexLoading: Promise<Katex> | null = null;

function loadKatex(): Promise<Katex> {
  katexLoading ??= import('katex').then(
    (module) => (katex = module.default),
    (error: unknown) => {
      katexLoading = null;
      throw error;
    },
  );
  return katexLoading;
}

function containsMath(tokens: Token[]): boolean {
  return tokens.some(
    (token) =>
      token.type === 'math_block' ||
      token.type === 'math_inline' ||
      (token.children !== null && containsMath(token.children)),
  );
}

const TASK_MARKER = /^\[([ xX])\](?=\s|$)\s?/;
/** A task item's source line, up to its box: quote markers, indent, list markers, `[`. */
const TASK_LINE = /^((?:[ \t]*>[ \t]?)*(?:[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)+\[)([ xX])\](?=\s|$)/;

/**
 * Where a task item's tick sits in its source line (the character between `[` and `]`) and
 * whether it is ticked, or null when the line is not a task item.
 */
export function taskTick(line: string): { offset: number; checked: boolean } | null {
  const match = TASK_LINE.exec(line);
  return match ? { offset: match[1]!.length, checked: match[2] !== ' ' } : null;
}

interface MathRenderEnv {
  [key: string | symbol]: unknown;
  nonce: string;
  slots: string[];
  macros: Record<string, string>;
  unclosedFromBySrc: Map<string, Map<number, number>>;
}

function isEscaped(src: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && src.charCodeAt(i) === 0x5c; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

/** Block display math: `$$ ... $$` on one line or across multiple lines. */
function mathBlock(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const start = state.bMarks[startLine]! + state.tShift[startLine]!;
  const max = state.eMarks[startLine]!;

  if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
  if (start + 2 > max || state.src.slice(start, start + 2) !== '$$') return false;

  const firstRest = state.src.slice(start + 2, max);
  const inlineClose = findClosingDoubleDollar(firstRest);
  if (inlineClose >= 0) {
    if (firstRest.slice(inlineClose + 2).trim() !== '') return false;
    const content = firstRest.slice(0, inlineClose).trim();
    if (content === '') return false;
    if (silent) return true;
    state.line = startLine + 1;
    const token = state.push('math_block', 'div', 0);
    token.block = true;
    token.content = content;
    token.map = [startLine, state.line];
    token.markup = '$$';
    return true;
  }

  const env = state.env as MathRenderEnv | undefined;
  const byEndLine = env?.unclosedFromBySrc?.get(state.src);
  const unclosedFrom = byEndLine?.get(endLine);
  if (unclosedFrom !== undefined && startLine >= unclosedFrom) return false;
  let nextLine = startLine;
  let foundClose = false;
  let brokeEarly = false;
  let closeLineEnd = '';

  while (nextLine + 1 < endLine) {
    nextLine++;
    const lineStart = state.bMarks[nextLine]! + state.tShift[nextLine]!;
    const lineMax = state.eMarks[nextLine]!;
    if (lineStart < lineMax && state.sCount[nextLine]! < state.blkIndent) {
      brokeEarly = true;
      break;
    }

    const line = state.src.slice(lineStart, lineMax);
    const trimmed = line.trimEnd();
    if (trimmed.endsWith('$$') && !isEscaped(trimmed, trimmed.length - 2)) {
      closeLineEnd = trimmed.slice(0, -2);
      foundClose = true;
      break;
    }
  }

  if (!foundClose) {
    if (!brokeEarly && env?.unclosedFromBySrc) {
      let map = byEndLine;
      if (!map) {
        map = new Map();
        env.unclosedFromBySrc.set(state.src, map);
      }
      map.set(endLine, unclosedFrom === undefined ? startLine : Math.min(unclosedFrom, startLine));
    }
    return false;
  }
  if (silent) return true;

  const lines: string[] = [];
  if (firstRest.trim() !== '') lines.push(firstRest);
  for (let line = startLine + 1; line < nextLine; line++) {
    lines.push(state.src.slice(state.bMarks[line]!, state.eMarks[line]!));
  }
  if (closeLineEnd.trim() !== '') lines.push(closeLineEnd);

  state.line = nextLine + 1;
  const token = state.push('math_block', 'div', 0);
  token.block = true;
  token.content = lines.join('\n').trim();
  token.map = [startLine, state.line];
  token.markup = '$$';
  return true;
}

function findClosingDoubleDollar(text: string): number {
  for (let i = 0; i < text.length - 1; i++) {
    if (text.charCodeAt(i) === 0x5c) {
      i++;
      continue;
    }
    if (text.charCodeAt(i) === 0x24 && text.charCodeAt(i + 1) === 0x24) {
      return i;
    }
  }
  return -1;
}

/** Inline math: `$...$` (single-line, currency-safe) or inline `$$...$$`. */
function mathInline(state: StateInline, silent: boolean): boolean {
  const pos = state.pos;
  if (state.src.charCodeAt(pos) !== 0x24) return false;

  if (pos + 1 < state.posMax && state.src.charCodeAt(pos + 1) === 0x24) {
    for (let i = pos + 2; i < state.posMax - 1; i++) {
      if (state.src.charCodeAt(i) === 0x5c) {
        i++;
        continue;
      }
      if (state.src.charCodeAt(i) === 0x24 && state.src.charCodeAt(i + 1) === 0x24) {
        const content = state.src.slice(pos + 2, i).trim();
        if (content === '') return false;
        if (!silent) {
          const token = state.push('math_inline', 'span', 0);
          token.content = content;
          token.markup = '$$';
          token.meta = { display: true };
        }
        state.pos = i + 2;
        return true;
      }
    }
    return false;
  }

  const start = pos + 1;
  if (start >= state.posMax) return false;
  const first = state.src.charCodeAt(start);
  if (first === 0x20 || first === 0x09 || first === 0x0a || first === 0x0d || first === 0x24) return false;

  for (let i = start; i < state.posMax; i++) {
    const ch = state.src.charCodeAt(i);
    if (ch === 0x0a || ch === 0x0d) return false;
    if (ch === 0x5c) {
      i++;
      continue;
    }
    if (ch === 0x60) {
      let openTicks = 1;
      while (i + openTicks < state.posMax && state.src.charCodeAt(i + openTicks) === 0x60) openTicks++;
      let scan = i + openTicks;
      let closed = -1;
      while (scan < state.posMax) {
        const sc = state.src.charCodeAt(scan);
        if (sc === 0x0a || sc === 0x0d) break;
        if (sc === 0x60) {
          let closeTicks = 1;
          while (scan + closeTicks < state.posMax && state.src.charCodeAt(scan + closeTicks) === 0x60) closeTicks++;
          if (closeTicks === openTicks) {
            closed = scan + closeTicks - 1;
            break;
          }
          scan += closeTicks;
          continue;
        }
        scan++;
      }
      if (closed >= 0) {
        i = closed;
        continue;
      }
    }
    if (ch === 0x24) {
      if (i === start) return false;
      const prev = state.src.charCodeAt(i - 1);
      if (prev === 0x20 || prev === 0x09 || prev === 0x0a || prev === 0x0d) return false;
      const after = i + 1 < state.posMax ? state.src.charCodeAt(i + 1) : 0;
      if (after >= 0x30 && after <= 0x39) return false;
      if (!silent) {
        const token = state.push('math_inline', 'span', 0);
        token.content = state.src.slice(start, i);
        token.markup = '$';
        token.meta = { display: false };
      }
      state.pos = i + 1;
      return true;
    }
  }
  return false;
}

/** Terminates a paragraph or `<dd>` when a `<dt>` + `:` pair immediately follows without a blank line. */
function deflistTermBoundary(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (!silent || startLine + 1 >= endLine || state.isEmpty(startLine)) return false;
  const curStart = state.bMarks[startLine]! + state.tShift[startLine]!;
  const curChar = state.src.charCodeAt(curStart);
  if (curChar === 0x3a || curChar === 0x7e) return false;
  if (state.sCount[startLine]! > state.blkIndent && state.parentType !== 'paragraph') return false;
  const nextStart = state.bMarks[startLine + 1]! + state.tShift[startLine + 1]!;
  const nextMax = state.eMarks[startLine + 1]!;
  if (nextStart >= nextMax || state.sCount[startLine + 1]! > state.sCount[startLine]!) return false;
  const marker = state.src.charCodeAt(nextStart);
  if (marker !== 0x3a && marker !== 0x7e) return false;
  const nextAfter = nextStart + 1;
  return nextAfter === nextMax || state.src.charCodeAt(nextAfter) === 0x20 || state.src.charCodeAt(nextAfter) === 0x09;
}

/**
 * GFM task lists: `- [ ] item` / `- [x] item` become checkboxes, wrapped with the item's text in
 * a `<label>`. `data-task-line` is the item's first source line (0-based), so Read mode can
 * tick the box by editing the source.
 */
function taskLists(state: StateCore): void {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    const inline = tokens[i]!;
    const listItem = tokens[i - 2]!;
    if (inline.type !== 'inline' || tokens[i - 1]!.type !== 'paragraph_open' || listItem.type !== 'list_item_open') continue;
    const first = inline.children?.[0];
    const match = first?.type === 'text' ? TASK_MARKER.exec(first.content) : null;
    if (!first || !match || !listItem.map) continue;
    first.content = first.content.slice(match[0].length);
    const checkbox = new state.Token('html_inline', '', 0);
    checkbox.content = `<label><input type="checkbox" data-task-line="${listItem.map[0]}"${match[1] === ' ' ? '' : ' checked'}> `;
    const close = new state.Token('html_inline', '', 0);
    close.content = '</label>';
    inline.children!.unshift(checkbox);
    inline.children!.push(close);
    listItem.attrJoin('class', 'task-list-item');
  }
}

/** Leaf blocks that get a `data-line` (their first source line, 0-based) for scroll sync. */
const LINE_BLOCKS: Record<string, true> = { code_block: true, hr: true };

/**
 * Every rendered block that opens a tag (and every leaf block) records where its source starts.
 * Fences are marked by their renderer, since token attributes go on the inner `<code>`.
 */
function sourceLines(state: StateCore): void {
  for (const token of state.tokens) {
    if (!token.map || !token.block || token.hidden) continue;
    if (token.nesting === 1 || LINE_BLOCKS[token.type]) token.attrSet('data-line', String(token.map[0]));
  }
}

/**
 * A heading's anchor the way GitHub makes it: lower case, punctuation and symbols dropped,
 * spaces turned into hyphens.
 */
export function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

function inlineText(tokens: Token[]): string {
  let text = '';
  for (const token of tokens) {
    if (token.type === 'text' || token.type === 'code_inline' || token.type === 'math_inline') text += token.content;
    else if (token.children) text += inlineText(token.children);
  }
  return text;
}

/**
 * Heading ids for in-document links (`[Setup](#setup)`), de-duplicated GitHub style (`a`,
 * `a-1`, `a-2`). DOMPurify prefixes every id with `user-content-` (see `renderMarkdown`), so
 * an id can never clobber a `document` property; `anchorTarget` resolves links accordingly.
 */
function headingIds(state: StateCore): void {
  const used = new Set<string>();
  const tokens = state.tokens;
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.type !== 'heading_open') continue;
    const base = headingSlug(inlineText(tokens[i + 1]!.children ?? []));
    if (base === '') continue;
    let slug = base;
    for (let n = 1; used.has(slug); n++) slug = `${base}-${n}`;
    used.add(slug);
    token.attrSet('id', slug);
  }
}

/** Prefix DOMPurify gives ids and names (`SANITIZE_NAMED_PROPS`), as GitHub does. */
export const USER_CONTENT_PREFIX = 'user-content-';

/**
 * The element an in-document link (`#fragment`) points to inside `root`: the prefixed id or name
 * first, then the literal one. Null when nothing matches.
 */
export function anchorTarget(root: ParentNode, fragment: string): Element | null {
  let id = fragment.startsWith('#') ? fragment.slice(1) : fragment;
  try {
    id = decodeURIComponent(id);
  } catch {
    // A malformed escape is matched as written.
  }
  if (id === '') return null;
  const candidates = [USER_CONTENT_PREFIX + id, id];
  const named = [...root.querySelectorAll('[id], a[name]')];
  for (const candidate of candidates) {
    const found = named.find((el) => el.id === candidate || (el.tagName === 'A' && el.getAttribute('name') === candidate));
    if (found) return found;
  }
  return null;
}

function renderKatexSlot(latex: string, displayMode: boolean, env: MathRenderEnv): string {
  if (!katex) {
    // KaTeX could not be loaded: show the source rather than nothing.
    const code = `<code class="math-source">${markdown.utils.escapeHtml(latex)}</code>`;
    return displayMode ? `<pre>${code}</pre>\n` : code;
  }
  const rendered = katex.renderToString(latex, {
    displayMode,
    macros: env.macros,
    globalGroup: true,
    throwOnError: false,
    strict: false,
    trust: false,
  });
  if (displayMode && rendered.includes('<span class="katex-html" aria-hidden="true"></span>')) return '';
  // Slots are filled in after sanitizing, so the mark cannot come from the document itself.
  // Invalid LaTeX renders as its source in a katex-error span: visible text, so left unmarked
  // and searchable.
  const id = env.slots.push(rendered.startsWith('<span class="katex-error"') ? rendered : markMath(rendered)) - 1;
  return displayMode ? `<div data-dp-math="${env.nonce}-${id}"></div>\n` : `<span data-dp-math="${env.nonce}-${id}"></span>`;
}

// `breaks`: a single newline is a line break, as in the editor, rather than CommonMark's soft
// break, which the browser collapses to a space and runs consecutive lines together.
const markdown = new MarkdownIt({ html: true, linkify: true, typographer: true, breaks: true });
markdown.use(deflist);
markdown.block.ruler.before('deflist', 'deflist_term_boundary', deflistTermBoundary, {
  alt: ['paragraph', 'reference', 'blockquote'],
});
markdown.block.ruler.before('fence', 'math_block', mathBlock, {
  alt: ['paragraph', 'reference', 'blockquote', 'list'],
});
markdown.inline.ruler.after('escape', 'math_inline', mathInline);

/** HTML void elements: they never take a closing tag, so they always count as HTML. */
const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const TAG_NAME = '[A-Za-z][A-Za-z0-9-]*';
const TAG_ATTRIBUTES = `(?:\\s+[^\\s"'>/=]+(?:\\s*=\\s*(?:[^\\s"'=<>\`]+|'[^']*'|"[^"]*"))?)*\\s*`;
/** Every opening (name, `/>`) or closing (name) tag in a piece of raw HTML. */
const ANY_TAG = new RegExp(`<(${TAG_NAME})${TAG_ATTRIBUTES}(/?)>|</(${TAG_NAME})\\s*>`, 'g');
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/** Elements whose content is raw text, not HTML: tags in it are not tags. */
const RAW_TEXT_ELEMENT = /(<(script|style|pre|textarea)\b[^>]*>)([\s\S]*?)(<\/\2\s*>|$)/gi;
const blank = (text: string) => text.replace(/[^\n]/g, ' ');

interface TagOccurrence {
  token: Token;
  /** True for the first tag of an `html_block`, which decides whether the block is HTML at all. */
  leading: boolean;
}

/** All `html_block` and `html_inline` tokens in document order. */
function htmlTokens(tokens: Token[], found: Token[] = []): Token[] {
  for (const token of tokens) {
    if (token.type === 'html_block' || token.type === 'html_inline') found.push(token);
    if (token.children) htmlTokens(token.children, found);
  }
  return found;
}

/**
 * The opening tags that nothing later closes, found among the HTML markdown-it itself parsed.
 * That already leaves out code, fences, comments and escaped text, so a `</x>` in any of them
 * can never close an `<x>`. Each `</name>` pairs with the nearest still-open `<name>` before it.
 */
function unclosedOpeners(tokens: Token[]): TagOccurrence[] {
  const open = new Map<string, TagOccurrence[]>();
  for (const token of htmlTokens(tokens)) {
    const html = token.content
      .replace(HTML_COMMENT, blank)
      .replace(RAW_TEXT_ELEMENT, (_, openTag: string, __: string, body: string, closeTag: string) => openTag + blank(body) + closeTag);
    let first = true;
    for (const match of html.matchAll(ANY_TAG)) {
      const [, openName, selfClosing, closeName] = match;
      const leading = first && match.index === html.length - html.trimStart().length;
      first = false;
      if (openName !== undefined) {
        const name = openName.toLowerCase();
        if (selfClosing === '/' || VOID_ELEMENTS.has(name)) continue;
        let stack = open.get(name);
        if (!stack) open.set(name, (stack = []));
        stack.push({ token, leading: token.type === 'html_block' && leading });
      } else {
        open.get(closeName!.toLowerCase())?.pop();
      }
    }
  }
  return [...open.values()].flat();
}

/**
 * Tag-like text with no closing tag later on, such as a stray `<one>`, is shown as text. As raw
 * HTML, DOMPurify would drop the unknown tag, and an HTML block would also take the lines after
 * it out of Markdown. Runs after the inline rule so it sees exactly what markdown-it parsed as
 * HTML. Void and `/>` tags, closing tags and comments are left alone.
 */
function unclosedTagsAsText(state: StateCore): void {
  // An HTML block that opens with an unclosed tag becomes a paragraph, so its text is parsed as
  // Markdown again; its tags are then judged one by one as inline HTML below.
  const blocks = new Set(unclosedOpeners(state.tokens).filter((tag) => tag.leading).map((tag) => tag.token));
  if (blocks.size > 0) {
    const tokens: Token[] = [];
    for (const token of state.tokens) {
      if (!blocks.has(token)) {
        tokens.push(token);
        continue;
      }
      // Re-parse the text with the block parser, minus the HTML block rule that produced it, so
      // block syntax on the following lines (lists, quotes) still works.
      const parsed: Token[] = [];
      state.md.disable('html_block', true);
      try {
        state.md.block.parse(token.content, state.md, state.env, parsed);
      } finally {
        state.md.enable('html_block', true);
      }
      const firstLine = token.map?.[0] ?? 0;
      for (const block of parsed) {
        block.level += token.level;
        if (block.map) block.map = [block.map[0] + firstLine, block.map[1] + firstLine];
        if (block.type === 'inline') {
          block.children = [];
          state.md.inline.parse(block.content, state.md, state.env, block.children);
        }
        tokens.push(block);
      }
    }
    state.tokens = tokens;
  }

  for (const { token } of unclosedOpeners(state.tokens)) {
    if (token.type !== 'html_inline') continue;
    token.type = 'text';
  }
}

markdown.core.ruler.after('inline', 'unclosed_tags', unclosedTagsAsText);
markdown.core.ruler.push('task_lists', taskLists);
markdown.core.ruler.push('heading_ids', headingIds);
markdown.core.ruler.push('source_lines', sourceLines);

const renderFence = markdown.renderer.rules.fence!;
markdown.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const html = renderFence(tokens, idx, options, env, self);
  const line = tokens[idx]!.map?.[0];
  return line === undefined ? html : html.replace(/^<pre/, `<pre data-line="${line}"`);
};

markdown.renderer.rules.math_block = (tokens, idx, _options, env) =>
  renderKatexSlot(tokens[idx]!.content, true, env as unknown as MathRenderEnv);

markdown.renderer.rules.math_inline = (tokens, idx, _options, env) => {
  const token = tokens[idx]!;
  return renderKatexSlot(token.content, Boolean((token.meta as { display?: boolean } | null)?.display), env as unknown as MathRenderEnv);
};

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  const href = node.tagName === 'A' ? node.getAttribute('href') : null;
  if (href && !href.startsWith('#')) {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

/**
 * Markdown → sanitized HTML, safe to assign to innerHTML. Resolves without loading KaTeX
 * unless the document contains math.
 */
export async function renderMarkdown(source: string): Promise<string> {
  const env: MathRenderEnv = {
    nonce: `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
    slots: [],
    macros: {},
    unclosedFromBySrc: new Map(),
  };
  const tokens = markdown.parse(source, env);
  if (!katex && containsMath(tokens)) {
    try {
      await loadKatex();
    } catch (error) {
      console.error('DraftPane: could not load KaTeX, showing math as source', error);
    }
  }
  const sanitized = DOMPurify.sanitize(markdown.renderer.render(tokens, markdown.options, env), { SANITIZE_NAMED_PROPS: true });
  if (env.slots.length === 0) return sanitized;
  const placeholder = new RegExp(`<(?:div|span) data-dp-math="${env.nonce}-(\\d+)"><\\/(?:div|span)>`, 'g');
  return sanitized.replace(placeholder, (_, index: string) => env.slots[Number(index)] ?? '');
}
