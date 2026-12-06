import MarkdownIt, { type StateBlock, type StateCore, type StateInline, type Token } from 'markdown-it';
import deflist from 'markdown-it-deflist';
import DOMPurify from 'dompurify';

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

interface MathRenderEnv {
  [key: string | symbol]: unknown;
  nonce: string;
  slots: string[];
  macros: Record<string, string>;
  unclosedFromBySrc: Map<string, Map<number, number>>;
  closedOpenTagsBySrc: Map<string, Set<number>>;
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

/** GFM task lists: `- [ ] item` / `- [x] item` become disabled checkboxes. */
function taskLists(state: StateCore): void {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    const inline = tokens[i]!;
    const listItem = tokens[i - 2]!;
    if (inline.type !== 'inline' || tokens[i - 1]!.type !== 'paragraph_open' || listItem.type !== 'list_item_open') continue;
    const first = inline.children?.[0];
    const match = first?.type === 'text' ? TASK_MARKER.exec(first.content) : null;
    if (!first || !match) continue;
    first.content = first.content.slice(match[0].length);
    const checkbox = new state.Token('html_inline', '', 0);
    checkbox.content = `<input type="checkbox" disabled${match[1] === ' ' ? '' : ' checked'}> `;
    inline.children!.unshift(checkbox);
    listItem.attrJoin('class', 'task-list-item');
  }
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
  const id = env.slots.push(rendered) - 1;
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
/** An opening tag exactly at `lastIndex`: its name and whether it ends in `/>`. */
const OPEN_TAG_AT = new RegExp(`<(${TAG_NAME})${TAG_ATTRIBUTES}(/?)>`, 'y');
/** Every opening (name, `/>`) or closing (name) tag in a source. */
const ANY_TAG = new RegExp(`<(${TAG_NAME})${TAG_ATTRIBUTES}(/?)>|</(${TAG_NAME})\\s*>`, 'g');

/** Blockquote and list markers that may precede a fence line inside a container. */
const CONTAINER_PREFIX = '(?:[ \\t>]|[-*+](?=[ \\t])|\\d+[.)](?=[ \\t]))*';
const CODE_FENCE = new RegExp(
  `^${CONTAINER_PREFIX}(\`{3,}|~{3,})[^\\n]*(?:\\n[\\s\\S]*?(?:\\n${CONTAINER_PREFIX}\\1[\`~]*[ \\t]*(?=\\n|$)|$)|$)`,
  'gm',
);
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const CODE_SPAN = /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g;

/**
 * `src` with fenced code (also inside lists and quotes), HTML comments and code spans blanked
 * out (same length, so offsets hold), so tag-like text in them is not paired.
 */
function maskCode(src: string): string {
  const blank = (text: string) => text.replace(/[^\n]/g, ' ');
  return src.replace(CODE_FENCE, blank).replace(HTML_COMMENT, blank).replace(CODE_SPAN, blank);
}

/**
 * Offsets of the opening tags in `src` that a later closing tag closes. One pass pairs each
 * `</name>` with the nearest still-open `<name>` before it, so a stray `<x>` stays unclosed even
 * when a separate `<x>...</x>` follows it. Cached per source, as markdown-it asks once per tag.
 */
function closedOpenTags(src: string, env: MathRenderEnv | undefined): Set<number> {
  const cached = env?.closedOpenTagsBySrc?.get(src);
  if (cached) return cached;
  const closed = new Set<number>();
  const open = new Map<string, number[]>();
  for (const match of maskCode(src).matchAll(ANY_TAG)) {
    const [, openName, selfClosing, closeName] = match;
    if (openName !== undefined) {
      const name = openName.toLowerCase();
      if (selfClosing === '/' || VOID_ELEMENTS.has(name)) continue;
      let stack = open.get(name);
      if (!stack) open.set(name, (stack = []));
      stack.push(match.index);
    } else {
      const opener = open.get(closeName!.toLowerCase())?.pop();
      if (opener !== undefined) closed.add(opener);
    }
  }
  env?.closedOpenTagsBySrc?.set(src, closed);
  return closed;
}

/**
 * True when `src` has an opening tag at `pos` that nothing later closes, such as a stray
 * `<one>` in prose. Those are shown as text: as raw HTML, DOMPurify would drop the unknown tag
 * and an HTML block would take the lines after it out of Markdown. Void and `/>` tags, closing
 * tags, comments and anything that is not an opening tag are left to markdown-it.
 */
function isUnclosedOpenTag(src: string, pos: number, env: MathRenderEnv | undefined): boolean {
  OPEN_TAG_AT.lastIndex = pos;
  const match = OPEN_TAG_AT.exec(src);
  if (!match || match[2] === '/' || VOID_ELEMENTS.has(match[1]!.toLowerCase())) return false;
  return !closedOpenTags(src, env).has(pos);
}

/** The function markdown-it registered for rule `name`, so it can be wrapped. */
function builtinRule<Fn>(ruler: { __rules__: Array<{ name: string; fn: Fn }> }, name: string): Fn {
  const rule = ruler.__rules__.find((entry) => entry.name === name);
  if (!rule) throw new Error(`markdown-it has no "${name}" rule`);
  return rule.fn;
}

const htmlBlock = builtinRule(markdown.block.ruler, 'html_block');
markdown.block.ruler.at('html_block', (state, startLine, endLine, silent) => {
  const pos = state.bMarks[startLine]! + state.tShift[startLine]!;
  if (isUnclosedOpenTag(state.src, pos, state.env as MathRenderEnv | undefined)) return false;
  return htmlBlock(state, startLine, endLine, silent);
});

const htmlInline = builtinRule(markdown.inline.ruler, 'html_inline');
markdown.inline.ruler.at('html_inline', (state, silent) => {
  if (isUnclosedOpenTag(state.src, state.pos, state.env as MathRenderEnv | undefined)) return false;
  return htmlInline(state, silent);
});
markdown.core.ruler.push('task_lists', taskLists);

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
    closedOpenTagsBySrc: new Map(),
  };
  const tokens = markdown.parse(source, env);
  if (!katex && containsMath(tokens)) {
    try {
      await loadKatex();
    } catch (error) {
      console.error('DraftPane: could not load KaTeX, showing math as source', error);
    }
  }
  const sanitized = DOMPurify.sanitize(markdown.renderer.render(tokens, markdown.options, env));
  if (env.slots.length === 0) return sanitized;
  const placeholder = new RegExp(`<(?:div|span) data-dp-math="${env.nonce}-(\\d+)"><\\/(?:div|span)>`, 'g');
  return sanitized.replace(placeholder, (_, index: string) => env.slots[Number(index)] ?? '');
}
