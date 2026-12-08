import { Facet, Prec, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  type Panel,
  ViewPlugin,
  type ViewUpdate,
  getPanel,
  keymap,
  panels,
  showPanel,
} from '@codemirror/view';
import type { SearchQuery } from '@codemirror/search';
import { debounce } from './debounce';
import {
  DEFAULT_FIND_OPTIONS,
  SEED_LIMIT,
  buildQuery,
  escapeRegExp,
  matchStatus,
  matchesFor,
  nearestMatch,
  regexpError,
  replaceAll,
  replaceOne,
  selectMatch,
  stepMatch,
  type FindOptions,
} from './find';

/**
 * The find and replace panel: a small floating widget in the top-right corner of the editor,
 * modelled on VS Code's. All searching goes through `find.ts`; this file is the CodeMirror
 * state, match highlighting, the panel DOM and its keyboard handling.
 */

/** Options and replace-row state that outlive a single document (kept by `MarkdownEditor`). */
export interface FindMemory {
  options: FindOptions;
  replaceOpen: boolean;
}

/** After an edit, counts and highlights are refreshed once typing pauses. */
export const FIND_REFRESH_MS = 150;

/**
 * In documents longer than this (characters), typing in the find input searches once typing
 * pauses instead of on every keystroke, since each search may scan the whole document.
 */
export const LARGE_DOC = 500_000;
export const LARGE_DOC_INPUT_MS = 250;

interface FindState {
  open: boolean;
  replaceOpen: boolean;
  options: FindOptions;
  query: SearchQuery;
}

const findMemory = Facet.define<FindMemory, FindMemory | null>({ combine: (values) => values[0] ?? null });

const openEffect = StateEffect.define<null>();
const closeEffect = StateEffect.define<null>();
const optionsEffect = StateEffect.define<FindOptions>();
const replaceOpenEffect = StateEffect.define<boolean>();
const refreshEffect = StateEffect.define<null>();

const findField = StateField.define<FindState>({
  create(state) {
    const memory = state.facet(findMemory);
    const options = memory?.options ?? DEFAULT_FIND_OPTIONS;
    return { open: false, replaceOpen: memory?.replaceOpen ?? false, options, query: buildQuery(options) };
  },
  update(value, tr) {
    let next = value;
    for (const effect of tr.effects) {
      if (effect.is(openEffect)) next = { ...next, open: true };
      else if (effect.is(closeEffect)) next = { ...next, open: false };
      else if (effect.is(replaceOpenEffect)) next = { ...next, replaceOpen: effect.value };
      else if (effect.is(optionsEffect)) next = { ...next, options: effect.value, query: buildQuery(effect.value) };
    }
    return next;
  },
  provide: (field) => showPanel.from(field, (value) => (value.open ? createFindPanel : null)),
});

function findState(state: EditorState): FindState | null {
  return state.field(findField, false) ?? null;
}

export function isFindOpen(state: EditorState): boolean {
  return findState(state)?.open ?? false;
}

function remember(state: EditorState, patch: Partial<FindMemory>): void {
  const memory = state.facet(findMemory);
  if (memory) Object.assign(memory, patch);
}

/** Changes the query; unless only the replacement changed, selects the nearest match (find as you type). */
function applyOptions(view: EditorView, options: FindOptions): void {
  const current = findState(view.state);
  if (!current) return;
  remember(view.state, { options });
  const searchChanged =
    options.search !== current.options.search ||
    options.caseSensitive !== current.options.caseSensitive ||
    options.wholeWord !== current.options.wholeWord ||
    options.regexp !== current.options.regexp;
  const query = buildQuery(options);
  const match = searchChanged ? nearestMatch(view.state, matchesFor(view.state, query)) : null;
  view.dispatch({ effects: optionsEffect.of(options), ...(match ? selectMatch(match) : {}) });
}

function setReplaceOpen(view: EditorView, open: boolean): void {
  remember(view.state, { replaceOpen: open });
  view.dispatch({ effects: replaceOpenEffect.of(open) });
}

/**
 * Opens the panel (or refocuses it). A single-line selection seeds the query, escaped when
 * regex mode is on, unless it is already a match of the current query. `replace` also expands
 * the replace row, unless the document is read-only.
 */
export function openFind(view: EditorView, replace = false): boolean {
  panelOf(view)?.flush();
  const current = findState(view.state);
  if (!current) return false;
  const { state } = view;
  const sel = state.selection.main;
  let options = current.options;
  // A selection that is already a match (found with the current query) keeps the query, so a
  // regex is not replaced by the literal text it found.
  const onMatch = current.query.valid && matchesFor(state, current.query).indexOf(sel.from, sel.to) >= 0;
  if (!sel.empty && !onMatch && sel.to - sel.from <= SEED_LIMIT) {
    const text = state.sliceDoc(sel.from, sel.to);
    if (!text.includes('\n')) options = { ...options, search: options.regexp ? escapeRegExp(text) : text };
  }
  const showReplace = replace && !state.readOnly;
  remember(state, { options, ...(showReplace ? { replaceOpen: true } : {}) });
  const effects: StateEffect<unknown>[] = [openEffect.of(null), optionsEffect.of(options)];
  if (showReplace) effects.push(replaceOpenEffect.of(true));
  view.dispatch({ effects });
  panelOf(view)?.focusInput(showReplace && options.search !== '' ? 'replace' : 'find');
  return true;
}

/**
 * Reopens the panel after the editor loads another document (a new `EditorState`), keeping
 * the query and, if it had it, keyboard focus. Does not seed from the selection.
 */
export function restoreFind(view: EditorView, focus: boolean): void {
  if (!findState(view.state) || isFindOpen(view.state)) return;
  view.dispatch({ effects: openEffect.of(null) });
  if (focus) panelOf(view)?.focusInput('find');
}

/**
 * Applies a query still waiting for typing to pause (large documents). Call before replacing
 * the editor state, since the next state's panel starts from the remembered query.
 */
export function flushFind(view: EditorView): void {
  panelOf(view)?.flush();
}

/** Whether keyboard focus is inside the find panel. */
export function findHasFocus(view: EditorView): boolean {
  return panelOf(view)?.dom.contains(document.activeElement) ?? false;
}

export function closeFind(view: EditorView): boolean {
  if (!isFindOpen(view.state)) return false;
  panelOf(view)?.flush();
  const hadFocus = findHasFocus(view);
  view.dispatch({ effects: closeEffect.of(null) });
  if (hadFocus) view.focus();
  return true;
}

/** Next (1) or previous (-1) match; opens the panel instead when it is closed. */
export function stepFind(view: EditorView, direction: 1 | -1): boolean {
  panelOf(view)?.flush();
  const current = findState(view.state);
  if (!current) return false;
  if (!current.open) return openFind(view);
  const match = stepMatch(view.state, matchesFor(view.state, current.query), direction);
  if (match) view.dispatch(selectMatch(match));
  return true;
}

function runReplace(view: EditorView): void {
  const current = findState(view.state);
  if (!current) return;
  const spec = replaceOne(view.state, current.options);
  // An explicit action recounts at once rather than after the typing pause.
  if (spec) view.dispatch(spec, { effects: refreshEffect.of(null) });
}

function runReplaceAll(view: EditorView): void {
  const current = findState(view.state);
  if (!current) return;
  const result = replaceAll(view.state, current.options);
  if (!result) return;
  const noun = result.count === 1 ? 'occurrence' : 'occurrences';
  view.dispatch({
    ...result.spec,
    effects: [EditorView.announce.of(`Replaced ${result.count} ${noun}`), refreshEffect.of(null)],
  });
}

export type FindShortcut = 'find' | 'replace' | 'next' | 'previous';

/**
 * Maps a keydown to a find shortcut: Ctrl/Cmd+F, Ctrl+H (Cmd+Option+F on macOS, where Cmd+H
 * hides the app), F3 / Shift+F3 and Ctrl/Cmd+G / Shift+Ctrl/Cmd+G.
 */
export function findShortcut(event: KeyboardEvent, mac: boolean): FindShortcut | null {
  if (event.isComposing) return null;
  const primary = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const key = event.key.toLowerCase();
  if (event.key === 'F3' && !event.ctrlKey && !event.metaKey && !event.altKey) return event.shiftKey ? 'previous' : 'next';
  if (!primary) return null;
  if (mac && event.altKey && !event.shiftKey && event.code === 'KeyF') return 'replace';
  if (event.altKey) return null;
  if (key === 'g') return event.shiftKey ? 'previous' : 'next';
  if (event.shiftKey) return null;
  if (key === 'f') return 'find';
  if (!mac && key === 'h') return 'replace';
  return null;
}

// ── Highlighting ──────────────────────────────────────────────────────────────

const matchMark = Decoration.mark({ class: 'cm-find-match' });
const currentMark = Decoration.mark({ class: 'cm-find-match cm-find-match-current' });

function buildHighlights(view: EditorView): DecorationSet {
  const current = findState(view.state);
  if (!current?.open || !current.query.valid) return Decoration.none;
  const list = matchesFor(view.state, current.query);
  const { main } = view.state.selection;
  const builder = new RangeSetBuilder<Decoration>();
  let last = -1;
  for (const { from, to } of view.visibleRanges) {
    let i = list.firstEndingAfter(from);
    if (i < 0) break;
    list.ensurePast(to);
    for (i = Math.max(i, last + 1); i < list.length; i++) {
      const match = list.at(i);
      if (match.from >= to) break;
      builder.add(match.from, match.to, match.from === main.from && match.to === main.to ? currentMark : matchMark);
      last = i;
    }
  }
  return builder.finish();
}

const findHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private timer: number | undefined;

    constructor(readonly view: EditorView) {
      this.decorations = buildHighlights(view);
    }

    update(update: ViewUpdate): void {
      const now = findState(update.state);
      if (!now?.open) {
        this.cancel();
        this.decorations = Decoration.none;
        return;
      }
      const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshEffect)));
      if (update.docChanged && !refreshed) {
        // Rescanning on every keystroke is wasteful in big documents: keep the old marks in
        // place and rescan once typing pauses.
        this.decorations = this.decorations.map(update.changes);
        this.schedule();
        return;
      }
      if (refreshed || now !== findState(update.startState) || update.selectionSet || update.viewportChanged) {
        this.decorations = buildHighlights(update.view);
      }
    }

    private schedule(): void {
      this.cancel();
      this.timer = window.setTimeout(() => {
        this.timer = undefined;
        this.view.dispatch({ effects: refreshEffect.of(null) });
      }, FIND_REFRESH_MS);
    }

    private cancel(): void {
      if (this.timer !== undefined) window.clearTimeout(this.timer);
      this.timer = undefined;
    }

    destroy(): void {
      this.cancel();
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// ── Panel ─────────────────────────────────────────────────────────────────────

/** Space kept between the floating panel and the first text line or a scrolled-to match. */
export const PANEL_GAP = 8;

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * How far the floating panel reaches down over the editor's scroll area, plus a gap, or 0
 * when it does not cover it at all (for example beside the text column on a wide window).
 * The editor reserves this much at the top of the text and as a scroll margin, so the panel
 * never hides a match, even the very first line.
 */
export function panelOverlap(panel: Box, scroller: Box): number {
  const empty = panel.bottom <= panel.top || panel.right <= panel.left;
  const covers =
    panel.left < scroller.right && panel.right > scroller.left && panel.top < scroller.bottom && panel.bottom > scroller.top;
  return empty || !covers ? 0 : Math.ceil(panel.bottom - scroller.top) + PANEL_GAP;
}

const ICONS = {
  chevron: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>',
  up: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M4 7l4-4 4 4" /></svg>',
  down: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M4 9l4 4 4-4" /></svg>',
  close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>',
};

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);
const MOD = MAC ? '⌘' : 'Ctrl+';

let panelIds = 0;

function button(className: string, label: string, html: string): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.title = label;
  el.setAttribute('aria-label', label.replace(/ \(.*\)$/, ''));
  el.innerHTML = html;
  return el;
}

function input(label: string, placeholder: string): HTMLInputElement {
  const el = document.createElement('input');
  el.type = 'text';
  el.className = 'find-input';
  el.placeholder = placeholder;
  el.autocomplete = 'off';
  el.spellcheck = false;
  el.setAttribute('aria-label', label);
  return el;
}

function setInactive(el: HTMLElement, value: boolean): void {
  el.setAttribute('aria-disabled', value ? 'true' : 'false');
}

export class FindPanel implements Panel {
  readonly dom: HTMLElement;
  readonly top = true;
  private readonly toggleReplace: HTMLButtonElement;
  private readonly findInput: HTMLInputElement;
  private readonly replaceInput: HTMLInputElement;
  private readonly caseButton: HTMLButtonElement;
  private readonly wordButton: HTMLButtonElement;
  private readonly regexpButton: HTMLButtonElement;
  private readonly count: HTMLElement;
  private readonly prevButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly replaceRow: HTMLElement;
  private readonly replaceButton: HTMLButtonElement;
  private readonly replaceAllButton: HTMLButtonElement;
  /** Height reserved above the text so the floating panel never covers it (`panelOverlap`). */
  overlap = 0;
  private resizeObserver: ResizeObserver | null = null;
  private readonly onWindowResize = (): void => this.measure();
  /** Applies the typed query; delayed in large documents (see `LARGE_DOC`). */
  private readonly typed = debounce(() => this.patch({ search: this.findInput.value }), LARGE_DOC_INPUT_MS);

  constructor(private readonly view: EditorView) {
    const id = `find-panel-${++panelIds}`;
    this.dom = document.createElement('div');
    this.dom.className = 'find-panel';
    this.dom.setAttribute('role', 'search');
    this.dom.setAttribute('aria-label', 'Find and replace');

    this.toggleReplace = button('find-toggle-replace', `Toggle replace (${MAC ? '⌘⌥F' : 'Ctrl+H'})`, ICONS.chevron);
    this.toggleReplace.setAttribute('aria-controls', `${id}-replace`);

    this.findInput = input('Find', 'Find');
    this.count = document.createElement('span');
    this.count.className = 'find-count';
    this.count.id = `${id}-count`;
    this.count.setAttribute('role', 'status');
    this.findInput.setAttribute('aria-describedby', this.count.id);

    this.caseButton = button('find-option', 'Match case', 'Aa');
    this.wordButton = button('find-option', 'Match whole word', '<span class="find-word">ab</span>');
    this.regexpButton = button('find-option', 'Use regular expression', '.*');
    this.prevButton = button('find-icon', 'Previous match (Shift+Enter)', ICONS.up);
    this.nextButton = button('find-icon', 'Next match (Enter)', ICONS.down);
    const closeButton = button('find-icon', 'Close (Escape)', ICONS.close);

    const findBox = document.createElement('div');
    findBox.className = 'find-field';
    findBox.append(this.findInput, this.caseButton, this.wordButton, this.regexpButton);

    const findRow = document.createElement('div');
    findRow.className = 'find-row';
    findRow.append(findBox, this.count, this.prevButton, this.nextButton, closeButton);

    this.replaceInput = input('Replace', 'Replace');
    this.replaceButton = button('find-text-button', 'Replace (Enter)', 'Replace');
    this.replaceAllButton = button('find-text-button', `Replace All (${MOD}${MAC ? '⌥' : 'Alt+'}Enter)`, 'All');
    this.replaceAllButton.setAttribute('aria-label', 'Replace All');
    const replaceField = document.createElement('div');
    replaceField.className = 'find-field';
    replaceField.append(this.replaceInput);
    this.replaceRow = document.createElement('div');
    this.replaceRow.className = 'find-row find-replace-row';
    this.replaceRow.id = `${id}-replace`;
    this.replaceRow.append(replaceField, this.replaceButton, this.replaceAllButton);

    const rows = document.createElement('div');
    rows.className = 'find-rows';
    rows.append(findRow, this.replaceRow);
    this.dom.append(this.toggleReplace, rows);

    this.findInput.addEventListener('input', () => {
      if (this.view.state.doc.length > LARGE_DOC) this.typed.schedule();
      else this.patch({ search: this.findInput.value });
    });
    // Clicks and the panel's own keys first apply a pending query, so they never act on a stale one.
    this.dom.addEventListener('click', () => this.flush(), { capture: true });
    this.replaceInput.addEventListener('input', () => this.patch({ replace: this.replaceInput.value }));
    this.caseButton.addEventListener('click', () => this.patch({ caseSensitive: !this.options.caseSensitive }));
    this.wordButton.addEventListener('click', () => this.patch({ wholeWord: !this.options.wholeWord }));
    this.regexpButton.addEventListener('click', () => this.patch({ regexp: !this.options.regexp }));
    this.prevButton.addEventListener('click', () => this.step(-1));
    this.nextButton.addEventListener('click', () => this.step(1));
    closeButton.addEventListener('click', () => closeFind(view));
    this.toggleReplace.addEventListener('click', () => {
      const open = !this.state.replaceOpen;
      setReplaceOpen(view, open);
      if (open) this.replaceInput.focus();
    });
    // aria-disabled only mirrors the last count; the actions themselves do nothing when
    // there is nothing to do, so a count that is briefly stale after an edit never blocks them.
    this.replaceButton.addEventListener('click', () => runReplace(view));
    this.replaceAllButton.addEventListener('click', () => runReplaceAll(view));
    this.dom.addEventListener('keydown', (event) => this.onKeyDown(event));

    this.sync(true);
  }

  private get state(): FindState {
    return findState(this.view.state)!;
  }

  private get options(): FindOptions {
    return this.state.options;
  }

  private patch(patch: Partial<FindOptions>): void {
    applyOptions(this.view, { ...this.options, ...patch, search: this.findInput.value });
  }

  /** Applies a query that is still waiting for typing to pause. */
  flush(): void {
    this.typed.flush();
  }

  mount(): void {
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.measure());
      this.resizeObserver.observe(this.dom);
      this.resizeObserver.observe(this.view.scrollDOM);
    }
    window.addEventListener('resize', this.onWindowResize);
    this.measure();
  }

  destroy(): void {
    this.typed.cancel();
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.onWindowResize);
    this.setOverlap(0);
  }

  /** Re-measures how much of the text area the panel covers (reads in CodeMirror's measure phase). */
  private measure(): void {
    this.view.requestMeasure({
      key: this,
      read: () => panelOverlap(this.dom.getBoundingClientRect(), this.view.scrollDOM.getBoundingClientRect()),
      write: (overlap) => this.setOverlap(overlap),
    });
  }

  private setOverlap(overlap: number): void {
    if (overlap === this.overlap) return;
    this.overlap = overlap;
    // Reserved as top padding on the text (see styles.css), so the first line starts below the
    // panel, and as a scroll margin (see `findReplace`), so a match scrolled to does too.
    if (overlap > 0) this.view.dom.style.setProperty('--find-overlap', `${overlap}px`);
    else this.view.dom.style.removeProperty('--find-overlap');
  }

  private step(direction: 1 | -1): void {
    stepFind(this.view, direction);
  }

  focusInput(which: 'find' | 'replace'): void {
    const target = which === 'replace' && !this.replaceRow.hidden ? this.replaceInput : this.findInput;
    target.focus();
    target.select();
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === 'Enter' || event.key === 'Escape') this.flush();
    if (event.key === 'Escape') {
      event.preventDefault();
      closeFind(this.view);
      return;
    }
    if (event.key !== 'Enter') return;
    const mod = MAC ? event.metaKey : event.ctrlKey;
    if (event.target === this.findInput && !mod && !event.altKey) {
      event.preventDefault();
      this.step(event.shiftKey ? -1 : 1);
    } else if (event.target === this.replaceInput) {
      event.preventDefault();
      if (mod && event.altKey && !event.shiftKey) runReplaceAll(this.view);
      else if (!mod && !event.altKey && !event.shiftKey) runReplace(this.view);
    }
  }

  update(update: ViewUpdate): void {
    if (update.geometryChanged) this.measure();
    const before = findState(update.startState);
    const now = findState(update.state);
    const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshEffect)));
    // After an edit the count waits for the debounced refresh, like the highlights.
    const recount = refreshed || before !== now || (update.selectionSet && !update.docChanged);
    const layout = before !== now || update.state.readOnly !== update.startState.readOnly;
    if (recount || layout) this.sync(recount, before?.options !== now?.options);
  }

  private sync(recount: boolean, optionsChanged = true): void {
    const { state } = this.view;
    const { options, replaceOpen, query } = this.state;
    // Overwrite the input only when the query changed from outside (opening with a selection);
    // never while a typed query is still waiting to be applied.
    if (optionsChanged && this.findInput.value !== options.search) {
      this.typed.cancel();
      this.findInput.value = options.search;
    }
    if (this.replaceInput.value !== options.replace) this.replaceInput.value = options.replace;
    this.caseButton.setAttribute('aria-pressed', String(options.caseSensitive));
    this.wordButton.setAttribute('aria-pressed', String(options.wholeWord));
    this.regexpButton.setAttribute('aria-pressed', String(options.regexp));

    const canReplace = !state.readOnly;
    const showReplace = canReplace && replaceOpen;
    if (!showReplace && this.replaceRow.contains(document.activeElement)) this.findInput.focus();
    this.toggleReplace.hidden = !canReplace;
    this.toggleReplace.setAttribute('aria-expanded', String(showReplace));
    this.replaceRow.hidden = !showReplace;
    this.dom.classList.toggle('find-panel-replacing', showReplace);

    const error = regexpError(options);
    this.findInput.classList.toggle('find-input-error', error !== null);
    this.findInput.setAttribute('aria-invalid', String(error !== null));
    this.findInput.title = error ?? '';
    if (!recount) return;

    let text = '';
    let total = 0;
    if (error) {
      text = 'Invalid regex';
    } else if (query.valid) {
      const status = matchStatus(state, matchesFor(state, query));
      total = status.total;
      const shown = `${status.total}${status.complete ? '' : '+'}`;
      if (total === 0) text = 'No results';
      else if (status.current > 0) text = `${status.current} of ${shown}`;
      else text = `${shown} ${total === 1 && status.complete ? 'result' : 'results'}`;
    }
    this.count.textContent = text;
    this.count.classList.toggle('find-count-empty', total === 0 && options.search !== '');
    setInactive(this.prevButton, total === 0);
    setInactive(this.nextButton, total === 0);
    setInactive(this.replaceButton, total === 0 || !canReplace);
    setInactive(this.replaceAllButton, total === 0 || !canReplace);
  }
}

function createFindPanel(view: EditorView): Panel {
  return new FindPanel(view);
}

function panelOf(view: EditorView): FindPanel | null {
  return (getPanel(view, createFindPanel) as FindPanel | null) ?? null;
}

/**
 * Find and replace for one editor. `memory` carries the query across documents. `host`, when
 * given, is where the panel is placed (DraftPane floats it in the top-right corner of the
 * canvas); otherwise CodeMirror docks it above the text.
 */
export function findReplace(memory: FindMemory, host?: HTMLElement): Extension {
  return [
    findMemory.of(memory),
    host ? panels({ topContainer: host }) : [],
    EditorView.scrollMargins.of((view) => {
      const overlap = panelOf(view)?.overlap ?? 0;
      return overlap > 0 ? { top: overlap } : null;
    }),
    findField,
    findHighlighter,
    Prec.high(keymap.of([{ key: 'Escape', run: closeFind }])),
  ];
}
