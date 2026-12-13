import { regexpError, type FindOptions, type MatchStatus } from './find';
import { IS_MAC as MAC } from './ui';

/**
 * The find panel's DOM and the bits of rendering shared by the editor's panel
 * (`find-panel.ts`) and the rendered preview's (`preview-find.ts`), so both look and behave
 * the same.
 */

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

/**
 * The visible text column of a scroller that spans the window: the scroller's height, and the
 * width of `content` minus the side padding that centres the text. The panel only needs room
 * when it covers this, not the empty margins beside it.
 */
export function textColumn(scroller: Element, content: Element): Box {
  const outer = scroller.getBoundingClientRect();
  const inner = content.getBoundingClientRect();
  const style = getComputedStyle(content);
  return {
    top: outer.top,
    bottom: outer.bottom,
    left: inner.left + (parseFloat(style.paddingLeft) || 0),
    right: inner.right - (parseFloat(style.paddingRight) || 0),
  };
}

const ICONS = {
  chevron: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>',
  up: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M4 7l4-4 4 4" /></svg>',
  down: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M4 9l4 4 4-4" /></svg>',
  close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>',
};

const MOD = MAC ? '⌘' : 'Ctrl+';
const ALT = MAC ? '⌥' : 'Alt+';

/** Option toggles bound to Alt+letter inside both find panels (VS Code's keys), by physical key. */
const OPTION_KEYS: Record<string, 'caseSensitive' | 'wholeWord' | 'regexp'> = {
  KeyC: 'caseSensitive',
  KeyW: 'wholeWord',
  KeyR: 'regexp',
};

/**
 * The find option a keydown toggles (Alt+C case, Alt+W whole word, Alt+R regex), or null.
 * Matched by `event.code`, since Alt+letter types a different character on macOS and some layouts.
 */
export function optionShortcut(event: KeyboardEvent): 'caseSensitive' | 'wholeWord' | 'regexp' | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return null;
  return OPTION_KEYS[event.code] ?? null;
}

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

export function setInactive(el: HTMLElement, value: boolean): void {
  el.setAttribute('aria-disabled', value ? 'true' : 'false');
}

export interface FindPanelDom {
  dom: HTMLElement;
  toggleReplace: HTMLButtonElement;
  findInput: HTMLInputElement;
  replaceInput: HTMLInputElement;
  caseButton: HTMLButtonElement;
  wordButton: HTMLButtonElement;
  regexpButton: HTMLButtonElement;
  count: HTMLElement;
  prevButton: HTMLButtonElement;
  nextButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
  replaceRow: HTMLElement;
  replaceButton: HTMLButtonElement;
  replaceAllButton: HTMLButtonElement;
}

/** Builds the panel: a find row (input, option toggles, count, previous, next, close) and a replace row. */
export function createFindPanelDom(label: string): FindPanelDom {
  const id = `find-panel-${++panelIds}`;
  const dom = document.createElement('div');
  dom.className = 'find-panel';
  dom.setAttribute('role', 'search');
  dom.setAttribute('aria-label', label);

  const toggleReplace = button('find-toggle-replace', `Toggle replace (${MAC ? '⌘⌥F' : 'Ctrl+H'})`, ICONS.chevron);
  toggleReplace.setAttribute('aria-controls', `${id}-replace`);

  const findInput = input('Find', 'Find');
  const count = document.createElement('span');
  count.className = 'find-count';
  count.id = `${id}-count`;
  count.setAttribute('role', 'status');
  findInput.setAttribute('aria-describedby', count.id);

  const caseButton = button('find-option', `Match case (${ALT}C)`, 'Aa');
  const wordButton = button('find-option', `Match whole word (${ALT}W)`, '<span class="find-word">ab</span>');
  const regexpButton = button('find-option', `Use regular expression (${ALT}R)`, '.*');
  caseButton.setAttribute('aria-keyshortcuts', 'Alt+C');
  wordButton.setAttribute('aria-keyshortcuts', 'Alt+W');
  regexpButton.setAttribute('aria-keyshortcuts', 'Alt+R');
  const prevButton = button('find-icon', 'Previous match (Shift+Enter)', ICONS.up);
  const nextButton = button('find-icon', 'Next match (Enter)', ICONS.down);
  const closeButton = button('find-icon', 'Close (Escape)', ICONS.close);

  const findBox = document.createElement('div');
  findBox.className = 'find-field';
  findBox.append(findInput, caseButton, wordButton, regexpButton);

  const findRow = document.createElement('div');
  findRow.className = 'find-row';
  findRow.append(findBox, count, prevButton, nextButton, closeButton);

  const replaceInput = input('Replace', 'Replace');
  const replaceButton = button('find-text-button', 'Replace (Enter)', 'Replace');
  const replaceAllButton = button('find-text-button', `Replace All (${MOD}${MAC ? '⌥' : 'Alt+'}Enter)`, 'All');
  replaceAllButton.setAttribute('aria-label', 'Replace All');
  const replaceField = document.createElement('div');
  replaceField.className = 'find-field';
  replaceField.append(replaceInput);
  const replaceRow = document.createElement('div');
  replaceRow.className = 'find-row find-replace-row';
  replaceRow.id = `${id}-replace`;
  replaceRow.append(replaceField, replaceButton, replaceAllButton);

  const rows = document.createElement('div');
  rows.className = 'find-rows';
  rows.append(findRow, replaceRow);
  dom.append(toggleReplace, rows);

  return {
    dom,
    toggleReplace,
    findInput,
    replaceInput,
    caseButton,
    wordButton,
    regexpButton,
    count,
    prevButton,
    nextButton,
    closeButton,
    replaceRow,
    replaceButton,
    replaceAllButton,
  };
}

/** Shows the option toggles and the invalid-regex state; returns the regex error, if any. */
export function renderOptions(ui: FindPanelDom, options: FindOptions): string | null {
  ui.caseButton.setAttribute('aria-pressed', String(options.caseSensitive));
  ui.wordButton.setAttribute('aria-pressed', String(options.wholeWord));
  ui.regexpButton.setAttribute('aria-pressed', String(options.regexp));
  const error = regexpError(options);
  ui.findInput.classList.toggle('find-input-error', error !== null);
  ui.findInput.setAttribute('aria-invalid', String(error !== null));
  ui.findInput.title = error ?? '';
  return error;
}

/**
 * Shows the count ("3 of 12", "12 results", "No results", "Invalid regex", or nothing for an
 * empty query) and marks previous/next inactive when there is nothing to move to. `status` is
 * null when the query cannot be searched. Returns the number of matches counted.
 */
export function renderCount(ui: FindPanelDom, options: FindOptions, error: string | null, status: MatchStatus | null): number {
  let text = '';
  let total = 0;
  if (error) {
    text = 'Invalid regex';
  } else if (status) {
    total = status.total;
    const shown = `${status.total}${status.complete ? '' : '+'}`;
    if (total === 0) text = 'No results';
    else if (status.current > 0) text = `${status.current} of ${shown}`;
    else text = `${shown} ${total === 1 && status.complete ? 'result' : 'results'}`;
  }
  ui.count.textContent = text;
  ui.count.classList.toggle('find-count-empty', total === 0 && options.search !== '');
  setInactive(ui.prevButton, total === 0);
  setInactive(ui.nextButton, total === 0);
  return total;
}

/** Whether a keydown is the platform's primary modifier (Cmd on macOS, Ctrl elsewhere). */
export function primaryModifier(event: KeyboardEvent): boolean {
  return MAC ? event.metaKey : event.ctrlKey;
}
