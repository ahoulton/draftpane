import { EditorState } from '@codemirror/state';
import { debounce } from './debounce';
import {
  COUNT_LIMIT,
  MatchList,
  SEED_LIMIT,
  buildQuery,
  escapeRegExp,
  matchStatus,
  nearestMatch,
  stepMatch,
  type FindOptions,
  type Match,
} from './find';
import { FIND_REFRESH_MS, LARGE_DOC, LARGE_DOC_INPUT_MS, type FindMemory } from './find-panel';
import { isMarkedMath } from './math-mark';
import { createFindPanelDom, optionShortcut, panelOverlap, primaryModifier, renderCount, renderOptions, textColumn, type FindPanelDom } from './find-ui';

/**
 * Find in the rendered preview (Read mode, Formatted view). Replace does not apply: the preview
 * is not editable. The preview's visible text is flattened into one string (`indexPreview`) and
 * searched with exactly the same logic as the editor (`find.ts`), so options, counting, regexes
 * and their edge cases behave identically; matches map back to DOM ranges, which are shown with
 * the CSS Custom Highlight API without touching the rendered HTML.
 */

/** Elements whose start and end break the text, so a match never runs from one block into the next. */
const BLOCKS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'CAPTION', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET',
  'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN',
  'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);

/** Never searched and never shown: not text. */
const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);

/**
 * Shown but not searched (by `localName`, which keeps SVG and MathML lowercase): images, media,
 * form controls and math. They sit between pieces of text on screen, so they act as a boundary.
 */
const OPAQUE = new Set([
  'audio', 'canvas', 'embed', 'iframe', 'img', 'input', 'math', 'meter', 'object', 'progress', 'select', 'svg',
  'textarea', 'video',
]);

const MATCH_HIGHLIGHT = 'draftpane-find';
const CURRENT_HIGHLIGHT = 'draftpane-find-current';

export interface PreviewIndex {
  /** The flattened text as a CodeMirror state, so `find.ts` can search it. */
  state: EditorState;
  nodes: Text[];
  /** For each character of the text, the index into `nodes` it came from, or -1 for an inserted line break. */
  nodeOf: Int32Array;
  /** For each character of the text, its offset inside that node. */
  offsetOf: Int32Array;
  /** `breaks[i]` is how many inserted line breaks come before position `i` (length + 1 entries). */
  breaks: Int32Array;
  /** Where each node's characters start in the text (`nodes.length + 1` entries). */
  nodeStart: Int32Array;
}

/** Growable pair of position arrays (typed, so long pages stay compact). */
class PositionMap {
  nodeOf = new Int32Array(1024);
  offsetOf = new Int32Array(1024);
  length = 0;

  push(node: number, offset: number): void {
    if (this.length === this.nodeOf.length) {
      const nodeOf = new Int32Array(this.length * 2);
      nodeOf.set(this.nodeOf);
      this.nodeOf = nodeOf;
      const offsetOf = new Int32Array(this.length * 2);
      offsetOf.set(this.offsetOf);
      this.offsetOf = offsetOf;
    }
    this.nodeOf[this.length] = node;
    this.offsetOf[this.length] = offset;
    this.length++;
  }
}

/**
 * The app's own placeholders, tracked by identity: a class could also come from the author's
 * raw HTML, whose text must stay searchable.
 */
const placeholders = new WeakSet<Element>();

/** The preview's empty-state message, which find never searches. */
export function previewPlaceholder(message: string): HTMLElement {
  const el = document.createElement('p');
  el.className = 'preview-empty';
  el.textContent = message;
  placeholders.add(el);
  return el;
}

/** Not rendered at all, so it neither holds text nor separates the text around it. */
function unrendered(el: Element): boolean {
  if (SKIPPED_TAGS.has(el.tagName) || placeholders.has(el)) return true;
  if (el instanceof HTMLElement && el.hidden) return true;
  // display: none, closed <details> content, ...: browsers' own find skips it too.
  return typeof el.checkVisibility === 'function' && !el.checkVisibility();
}

/** Rendered but not searched: a boundary between the text before and after it. */
function opaque(el: Element): boolean {
  // KaTeX renders each formula twice (MathML and HTML); neither reads like its source. Only the
  // app's own (marked) output counts: the author's raw HTML may reuse the class names.
  return OPAQUE.has(el.localName) || isMarkedMath(el);
}

/**
 * Flattens the visible text of `root` as it reads on screen: whitespace collapsed outside
 * `<pre>`, hidden content left out. Every boundary in the text (a block's edges, each `<br>`,
 * and math, images or other content that is shown but not searched) becomes an inserted line
 * break, which `acceptFor` never lets a match cross.
 */
export function indexPreview(root: HTMLElement): PreviewIndex {
  const parts: string[] = [];
  const nodes: Text[] = [];
  const starts: number[] = [];
  const map = new PositionMap();
  /** The last character added, or '' at the start. */
  let last = '';
  const insertBreak = (): void => {
    parts.push('\n');
    map.push(-1, 0);
    last = '\n';
  };
  /**
   * A boundary between two runs of text: one break, however many edges meet there. A real
   * newline (the one ending a code block, say) does not count: it is text a regex can match.
   */
  const boundary = (): void => {
    if (map.length > 0 && map.nodeOf[map.length - 1]! >= 0) insertBreak();
  };
  const addText = (text: Text, pre: boolean): void => {
    const data = text.data;
    if (data === '') return;
    const node = nodes.push(text) - 1;
    starts.push(map.length);
    let out = '';
    for (let i = 0; i < data.length; i++) {
      let ch = data[i]!;
      if (pre) {
        // CodeMirror's Text treats "\r\n" and "\r" as line breaks; keep positions one-to-one.
        if (ch === '\r') {
          if (data[i + 1] === '\n') continue;
          ch = '\n';
        }
      } else if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
        if (last === '' || last === ' ' || last === '\n') continue;
        ch = ' ';
      }
      out += ch;
      map.push(node, i);
      last = ch;
    }
    if (out !== '') parts.push(out);
  };
  const walk = (parent: Node, pre: boolean): void => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE) {
        addText(child as Text, pre);
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element;
        if (unrendered(el)) continue;
        if (el.tagName === 'BR') {
          // Each <br> is its own line on screen, so consecutive ones each add a break.
          insertBreak();
          continue;
        }
        if (opaque(el)) {
          boundary();
          continue;
        }
        const block = BLOCKS.has(el.tagName);
        if (block) boundary();
        if (el.tagName === 'DETAILS' && !el.hasAttribute('open')) {
          // A closed <details> shows only its first <summary>; loose text in it is hidden too,
          // and text nodes have no visibility of their own to check.
          const summary = [...el.children].find((c) => c.tagName === 'SUMMARY');
          if (summary && !unrendered(summary)) walk(summary, pre);
        } else {
          walk(el, pre || el.tagName === 'PRE');
        }
        if (block) boundary();
      }
    }
  };
  walk(root, false);
  starts.push(map.length);
  const breaks = new Int32Array(map.length + 1);
  for (let i = 0; i < map.length; i++) breaks[i + 1] = breaks[i]! + (map.nodeOf[i]! < 0 ? 1 : 0);
  return {
    breaks,
    nodeStart: Int32Array.from(starts),
    state: EditorState.create({ doc: parts.join('') }),
    nodes,
    nodeOf: map.nodeOf.subarray(0, map.length),
    offsetOf: map.offsetOf.subarray(0, map.length),
  };
}

/**
 * Rejects matches containing an inserted line break, so a match (even a regex with `\n` or
 * `\s`) never runs from one block into the next. Real newlines inside `<pre>` still match.
 */
function acceptFor(index: PreviewIndex): (from: number, to: number) => boolean {
  return (from, to) => index.breaks[to] === index.breaks[from];
}

/**
 * The text position of a DOM boundary point inside the indexed text: the first character of
 * the node at or after `offset`. Null when the point is not in an indexed text node.
 */
export function flatPosition(index: PreviewIndex, container: Node, offset: number): number | null {
  const node = index.nodes.indexOf(container as Text);
  if (node < 0) return null;
  let pos = index.nodeStart[node]!;
  const end = index.nodeStart[node + 1]!;
  while (pos < end && index.nodeOf[pos] === node && index.offsetOf[pos]! < offset) pos++;
  return pos;
}

/** The DOM range a match covers, from its first to its last character with text on the page. */
export function rangeFor(index: PreviewIndex, match: Match): Range | null {
  let start = match.from;
  while (start < match.to && index.nodeOf[start]! < 0) start++;
  let end = match.to - 1;
  while (end >= start && index.nodeOf[end]! < 0) end--;
  if (start > end) return null;
  const range = document.createRange();
  range.setStart(index.nodes[index.nodeOf[start]!]!, index.offsetOf[start]!);
  range.setEnd(index.nodes[index.nodeOf[end]!]!, index.offsetOf[end]! + 1);
  return range;
}

function highlights(): HighlightRegistry | null {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined' ? CSS.highlights : null;
}

export interface OpenOptions {
  /** Use a single-line selection in the preview as the query (default true). */
  seed?: boolean;
  /** Move keyboard focus to the find input (default true). */
  focus?: boolean;
}

/** Find (no replace) for the rendered preview, sharing the editor's query through `memory`. */
export class PreviewFind {
  private ui: FindPanelDom | null = null;
  private index: PreviewIndex | null = null;
  private list: MatchList | null = null;
  private current: Match | null = null;
  /** Matches highlighted so far, in list order (up to `COUNT_LIMIT`). */
  private highlighted = 0;
  private allHighlight: Highlight | null = null;
  private returnFocus: HTMLElement | null = null;
  /**
   * Whether the reader selected something in the preview since the panel last seeded. Matches
   * are only highlighted, never selected, so without this a repeated Ctrl+F would reseed from
   * the selection the panel was opened with and overwrite whatever was typed since.
   */
  private selectionMoved = false;
  /**
   * Set when the panel opens while the preview is still empty because it is being rendered
   * (switching to Read mode with find open): the first re-index then moves to a match, as
   * opening would have. Later re-indexes (a <details> toggled, say) never move or scroll.
   */
  private moveWhenRendered = false;
  private readonly onSelectionChange = (event: Event): void => {
    // Selection changes inside text fields (the find input itself) fire on that field instead.
    if (event.target !== document) return;
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && this.preview.contains(selection.getRangeAt(0).commonAncestorContainer)) {
      this.selectionMoved = true;
    }
  };
  private overlap = 0;
  private readonly mutations = new MutationObserver((records) => {
    // Our own reserved padding is a style change on the preview itself; ignore it.
    if (records.some((r) => !(r.type === 'attributes' && r.target === this.preview))) this.reindex.schedule();
  });
  private resizeObserver: ResizeObserver | null = null;
  private readonly onResize = (): void => this.measure();
  private readonly reindex = debounce(() => this.rebuild(), FIND_REFRESH_MS);
  private readonly typed = debounce(() => this.applySearch(), LARGE_DOC_INPUT_MS);

  constructor(
    private readonly preview: HTMLElement,
    private readonly host: HTMLElement,
    private readonly memory: FindMemory,
  ) {
    // Escape while reading (focus on the preview or a control in it) closes find, as in the panel.
    preview.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing || !this.ui) return;
      event.preventDefault();
      this.close({ restoreFocus: false });
    });
  }

  get isOpen(): boolean {
    return this.ui !== null;
  }

  hasFocus(): boolean {
    return this.ui?.dom.contains(document.activeElement) ?? false;
  }

  /** Opens the panel (or refocuses it), searching from the top of what is on screen. */
  open({ seed = true, focus = true }: OpenOptions = {}): void {
    this.typed.flush();
    const opening = !this.ui;
    if (opening) {
      this.index = indexPreview(this.preview);
      this.moveWhenRendered = this.preview.firstChild === null;
    }
    const seeded = seed && this.index && (opening || this.selectionMoved) ? this.selectionSeed(this.index) : null;
    this.selectionMoved = false;
    if (seeded !== null) this.memory.options = seeded;
    if (!this.ui) {
      document.addEventListener('selectionchange', this.onSelectionChange);
      this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      this.ui = this.createUi();
      this.host.append(this.ui.dom);
      this.mutations.observe(this.preview, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['open', 'hidden', 'style', 'class'] });
      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => this.measure());
        this.resizeObserver.observe(this.ui.dom);
        this.resizeObserver.observe(this.preview);
      }
      window.addEventListener('resize', this.onResize);
      this.measure();
      this.search(true);
    } else if (seeded !== null) {
      this.search(true);
    }
    if (focus) {
      this.ui.findInput.focus();
      this.ui.findInput.select();
    }
  }

  close({ restoreFocus = true }: { restoreFocus?: boolean } = {}): void {
    if (!this.ui) return;
    this.typed.flush();
    const hadFocus = this.hasFocus();
    this.typed.cancel();
    this.reindex.cancel();
    this.mutations.disconnect();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('selectionchange', this.onSelectionChange);
    this.selectionMoved = false;
    this.moveWhenRendered = false;
    this.ui.dom.remove();
    this.ui = null;
    this.index = null;
    this.list = null;
    this.current = null;
    this.clearHighlights();
    this.setOverlap(0);
    if (hadFocus) {
      if (restoreFocus && this.returnFocus?.isConnected) this.returnFocus.focus();
      else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    }
    this.returnFocus = null;
  }

  /** Next (1) or previous (-1) match; opens the panel instead when it is closed. */
  step(direction: 1 | -1): void {
    if (!this.ui) {
      this.open();
      return;
    }
    this.typed.flush();
    this.reindex.flush();
    if (!this.index || !this.list) return;
    const match = stepMatch(this.stateAt(this.anchor()), this.list, direction);
    if (match) this.select(match);
  }

  private createUi(): FindPanelDom {
    const ui = createFindPanelDom('Find in page');
    // The preview cannot be edited: find only.
    ui.toggleReplace.hidden = true;
    ui.replaceRow.hidden = true;
    ui.findInput.value = this.memory.options.search;
    const patch = (change: Partial<FindOptions>): void => {
      this.memory.options = { ...this.memory.options, ...change, search: ui.findInput.value };
      this.typed.cancel();
      this.search(true);
    };
    ui.findInput.addEventListener('input', () => {
      if ((this.index?.state.doc.length ?? 0) > LARGE_DOC) this.typed.schedule();
      else this.applySearch();
    });
    ui.dom.addEventListener('click', () => this.typed.flush(), { capture: true });
    ui.caseButton.addEventListener('click', () => patch({ caseSensitive: !this.memory.options.caseSensitive }));
    ui.wordButton.addEventListener('click', () => patch({ wholeWord: !this.memory.options.wholeWord }));
    ui.regexpButton.addEventListener('click', () => patch({ regexp: !this.memory.options.regexp }));
    ui.prevButton.addEventListener('click', () => this.step(-1));
    ui.nextButton.addEventListener('click', () => this.step(1));
    ui.closeButton.addEventListener('click', () => this.close());
    ui.dom.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      const option = optionShortcut(event);
      if (option) {
        event.preventDefault();
        this.typed.flush();
        patch({ [option]: !this.memory.options[option] });
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      } else if (event.key === 'Enter' && event.target === ui.findInput && !primaryModifier(event) && !event.altKey) {
        event.preventDefault();
        this.step(event.shiftKey ? -1 : 1);
      }
    });
    return ui;
  }

  private applySearch(): void {
    if (!this.ui) return;
    this.memory.options = { ...this.memory.options, search: this.ui.findInput.value };
    this.search(true);
  }

  /**
   * A single-line selection inside the preview, as query options, or null. Like the editor's
   * find, a selection that is already a match of the current query keeps the query, so a regex
   * is not replaced by the literal text it found.
   */
  private selectionSeed(index: PreviewIndex): FindOptions | null {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    if (!this.preview.contains(range.commonAncestorContainer)) return null;
    const text = selection.toString();
    if (text === '' || text.length > SEED_LIMIT || /[\r\n]/.test(text)) return null;
    const options = this.memory.options;
    const query = buildQuery(options, acceptFor(index));
    if (query.valid) {
      const from = flatPosition(index, range.startContainer, range.startOffset);
      const to = flatPosition(index, range.endContainer, range.endOffset);
      if (from !== null && to !== null && new MatchList(index.state, query).indexOf(from, to) >= 0) return null;
    }
    return { ...options, search: options.regexp ? escapeRegExp(text) : text };
  }

  /** Re-runs the query; with `move`, selects the match nearest the current one or the top of the screen. */
  private search(move: boolean): void {
    if (!this.ui || !this.index) return;
    const options = this.memory.options;
    if (this.ui.findInput.value !== options.search) this.ui.findInput.value = options.search;
    const query = buildQuery(options, acceptFor(this.index));
    this.list = new MatchList(this.index.state, query);
    const from = this.anchor();
    this.current = null;
    this.clearHighlights();
    if (move && query.valid) {
      const match = nearestMatch(this.stateAt(from), this.list);
      if (match) {
        this.select(match);
        return;
      }
    }
    this.render();
  }

  /**
   * The preview changed (re-rendered, details toggled, math rescaled): index it again. The
   * current match is kept only if the same match still exists at the same place in the text.
   */
  private rebuild(): void {
    if (!this.ui) return;
    const previous = this.current;
    const move = this.moveWhenRendered;
    this.moveWhenRendered = false;
    this.index = indexPreview(this.preview);
    this.current = null;
    this.search(move);
    if (!move && previous && this.list && this.list.indexOf(previous.from, previous.to) >= 0) {
      this.current = previous;
      this.render();
    }
  }

  /** Where navigation starts: the current match, otherwise the first match on screen. */
  private anchor(): number {
    if (this.current) return this.current.from;
    if (!this.index || !this.list) return 0;
    const i = this.firstOnScreen();
    return i >= 0 ? this.list.at(i).from : this.index.state.doc.length;
  }

  private stateAt(pos: number): EditorState {
    const state = this.index!.state;
    const sel = this.current ?? { from: pos, to: pos };
    return state.update({ selection: { anchor: sel.from, head: sel.to } }).state;
  }

  /** Index of the first match whose text ends below the panel's bottom edge, or -1. */
  private firstOnScreen(): number {
    const list = this.list!;
    const index = this.index!;
    const top = this.preview.getBoundingClientRect().top + this.overlap;
    const bottomOf = (i: number): number => rangeFor(index, list.at(i))?.getBoundingClientRect().bottom ?? -Infinity;
    list.ensureCount(COUNT_LIMIT);
    while (!list.complete && list.length > 0 && bottomOf(list.length - 1) <= top) list.ensureCount(list.length * 2);
    if (list.length === 0 || bottomOf(list.length - 1) <= top) return -1;
    let lo = 0;
    let hi = list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bottomOf(mid) > top) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  private select(match: Match): void {
    this.current = match;
    this.render();
    const range = this.index ? rangeFor(this.index, match) : null;
    if (range) this.reveal(range);
  }

  /** Scrolls the preview so the range sits in the visible area below the panel. */
  private reveal(range: Range): void {
    const rect = range.getBoundingClientRect();
    const box = this.preview.getBoundingClientRect();
    const top = box.top + this.overlap;
    const bottom = box.bottom;
    if (rect.top >= top && rect.bottom <= bottom) return;
    const middle = (top + bottom) / 2;
    this.preview.scrollTop += (rect.top + rect.bottom) / 2 - middle;
  }

  private render(): void {
    const ui = this.ui;
    if (!ui || !this.index || !this.list) return;
    const options = this.memory.options;
    const error = renderOptions(ui, options);
    const status = !error && this.list.query.valid ? matchStatus(this.stateAt(0), this.list) : null;
    renderCount(ui, options, error, status);
    this.paint();
  }

  /** Highlights the counted matches (once per list) and the current one. */
  private paint(): void {
    const registry = highlights();
    if (!registry || !this.index || !this.list) return;
    const limit = Math.min(this.list.length, COUNT_LIMIT);
    if (!this.allHighlight) {
      this.allHighlight = new Highlight();
      registry.set(MATCH_HIGHLIGHT, this.allHighlight);
    }
    for (; this.highlighted < limit; this.highlighted++) {
      const range = rangeFor(this.index, this.list.at(this.highlighted));
      if (range) this.allHighlight.add(range);
    }
    const current = this.current ? rangeFor(this.index, this.current) : null;
    if (current) registry.set(CURRENT_HIGHLIGHT, new Highlight(current));
    else registry.delete(CURRENT_HIGHLIGHT);
  }

  private clearHighlights(): void {
    this.allHighlight = null;
    this.highlighted = 0;
    const registry = highlights();
    registry?.delete(MATCH_HIGHLIGHT);
    registry?.delete(CURRENT_HIGHLIGHT);
  }

  private measure(): void {
    if (!this.ui) return;
    this.setOverlap(panelOverlap(this.ui.dom.getBoundingClientRect(), textColumn(this.preview, this.preview)));
  }

  private setOverlap(overlap: number): void {
    if (overlap === this.overlap) return;
    this.overlap = overlap;
    // Raises the preview's top padding (see styles.css) so the first line starts below the panel.
    if (overlap > 0) this.preview.style.setProperty('--find-overlap', `${overlap}px`);
    else this.preview.style.removeProperty('--find-overlap');
  }
}
