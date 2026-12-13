import type { EditorView } from '@codemirror/view';
import { FORMAT_COMMANDS, ariaShortcut, formatState, runFormat, shortcutLabel, type FormatCommand, type FormatId } from './format';
import { IS_MAC } from './ui';

const HEADINGS: readonly FormatId[] = ['heading1', 'heading2', 'heading3', 'heading4', 'heading5', 'heading6'];

/** Buttons in display order; `heading` is the Heading menu button and a `|` starts a new group. */
const LAYOUT: readonly (FormatId | 'heading' | '|')[] = [
  'bold', 'italic', 'underline', 'strikethrough', 'code', '|',
  'link', '|',
  'heading', '|',
  'bulletList', 'numberedList', 'taskList', 'quote',
];

/** Above this many characters, button states refresh once the selection settles instead of right away. */
const LARGE_DOC_CHARS = 100_000;
const LARGE_DOC_REFRESH_MS = 250;

const GLYPHS: Partial<Record<FormatId, string>> = {
  bold: '<b>B</b>',
  italic: '<i>I</i>',
  underline: '<u>U</u>',
  strikethrough: '<s>S</s>',
  code: '&lt;/&gt;',
  link: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg>',
  bulletList: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" /></svg>',
  numberedList: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6h10M10 12h10M10 18h10M4 5l1.5-1v4M4 14h3l-3 3h3" /></svg>',
  taskList: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6l1.5 1.5L8 5M4 13l1.5 1.5L8 12M11 6h9M11 13h9M4 19h4M11 19h9" /></svg>',
  quote: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6v12M10 8h9M10 12h9M10 16h6" /></svg>',
};
const CARET = '<svg class="toolbar-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>';

const COMMANDS = new Map<FormatId, FormatCommand>(FORMAT_COMMANDS.map((c) => [c.id, c]));

function command(id: FormatId): FormatCommand {
  const found = COMMANDS.get(id);
  if (!found) throw new Error(`Unknown format ${id}`);
  return found;
}

function newButton(className: string, html: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.innerHTML = html;
  // Keep the editor focused and its selection intact when clicking.
  button.addEventListener('mousedown', (event) => event.preventDefault());
  return button;
}

/** The name is the command alone; the shortcut is in the tooltip and `aria-keyshortcuts`. */
function describe(element: HTMLElement, id: FormatId): void {
  const { label, keys } = command(id);
  element.title = `${label} (${shortcutLabel(keys, IS_MAC)})`;
  element.setAttribute('aria-keyshortcuts', ariaShortcut(keys, IS_MAC));
}

export interface Toolbar {
  /** Shows the toolbar (Write mode) or hides it. */
  setEnabled: (on: boolean) => void;
  /** Re-reads the selection to update pressed and unavailable states; call after editor updates. */
  refresh: () => void;
}

/**
 * Builds the formatting toolbar inside `host`. Every action goes through `runFormat()`, the
 * same code the keyboard shortcuts use. Buttons show whether their format is applied at the
 * selection (`aria-pressed`) and are marked `aria-disabled` where the command would do nothing.
 * Headings share one button that opens a menu (Paragraph, Heading 1–6).
 */
export function createToolbar(host: HTMLElement, getView: () => EditorView): Toolbar {
  const controls: HTMLButtonElement[] = [];
  const commandButtons = new Map<FormatId, HTMLButtonElement>();
  const run = (id: FormatId): void => {
    const view = getView();
    runFormat(view, id);
    view.focus();
  };

  // ── Heading menu ──
  const headingButton = newButton('toolbar-button toolbar-heading', `<span class="toolbar-heading-level">H</span>${CARET}`);
  headingButton.setAttribute('aria-label', 'Heading');
  headingButton.title = `Heading (${shortcutLabel('Mod-Alt-1', IS_MAC)}–6)`;
  headingButton.setAttribute('aria-haspopup', 'menu');
  headingButton.setAttribute('aria-expanded', 'false');
  const menu = document.createElement('div');
  menu.className = 'toolbar-menu';
  menu.id = `${host.id || 'format-toolbar'}-headings`;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Heading');
  menu.hidden = true;
  headingButton.setAttribute('aria-controls', menu.id);
  // Outside the toolbar, so its overflow clipping and edge mask never cut the menu off.
  document.body.append(menu);

  const menuItems: { id: FormatId | null; item: HTMLButtonElement }[] = [null, ...HEADINGS].map((id) => {
    const label = id ? command(id).label : 'Paragraph';
    const key = id ? `<span class="toolbar-menu-key" aria-hidden="true">${shortcutLabel(command(id).keys, IS_MAC)}</span>` : '';
    const item = newButton('toolbar-menu-item', `<span>${label}</span>${key}`);
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', 'false');
    item.tabIndex = -1;
    if (id) item.setAttribute('aria-keyshortcuts', ariaShortcut(command(id).keys, IS_MAC));
    menu.append(item);
    return { id, item };
  });

  /** The heading level applied at the selection (0 for none), and whether any heading command can act here. */
  const headingState = (): { level: number; available: boolean } => {
    const { state } = getView();
    const states = HEADINGS.map((id) => formatState(state, id));
    return { level: states.findIndex((s) => s.active) + 1, available: states.some((s) => s.available) };
  };

  const closeMenu = (refocus: boolean): void => {
    if (menu.hidden) return;
    menu.hidden = true;
    headingButton.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutsidePointer, true);
    if (refocus) headingButton.focus();
  };
  const onOutsidePointer = (event: PointerEvent): void => {
    const target = event.target as Node;
    if (!menu.contains(target) && !headingButton.contains(target)) closeMenu(false);
  };
  const openMenu = (focusLast = false): void => {
    const { level, available } = headingState();
    for (const { item } of menuItems) item.setAttribute('aria-disabled', String(!available));
    menuItems.forEach(({ item }, index) => item.setAttribute('aria-checked', String(index === level)));
    menu.hidden = false;
    headingButton.setAttribute('aria-expanded', 'true');
    // Below the button, or above it when the toolbar sits at the bottom of the screen.
    const anchor = headingButton.getBoundingClientRect();
    const height = menu.offsetHeight;
    const above = anchor.bottom + 4 + height > window.innerHeight && anchor.top - 4 - height >= 0;
    menu.style.top = `${Math.round(above ? anchor.top - 4 - height : anchor.bottom + 4)}px`;
    menu.style.left = `${Math.round(Math.max(8, Math.min(anchor.left, window.innerWidth - menu.offsetWidth - 8)))}px`;
    document.addEventListener('pointerdown', onOutsidePointer, true);
    const items = menuItems.map((m) => m.item);
    (focusLast ? items[items.length - 1] : items[level])?.focus();
  };

  headingButton.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu(true)));
  headingButton.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    openMenu(event.key === 'ArrowUp');
  });
  menuItems.forEach(({ id, item }, index) => {
    item.addEventListener('click', () => {
      if (item.getAttribute('aria-disabled') === 'true') return;
      const { level } = headingState();
      closeMenu(false);
      // Choosing the current level keeps it; Paragraph removes the current heading.
      const target = id ?? HEADINGS[level - 1];
      if (target && index !== level) run(target);
      else getView().focus();
    });
  });
  menu.addEventListener('keydown', (event) => {
    const items = menuItems.map((m) => m.item);
    const here = items.indexOf(event.target as HTMLButtonElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    const next =
      event.key === 'ArrowDown' ? (here + 1) % items.length
      : event.key === 'ArrowUp' ? (here - 1 + items.length) % items.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
      : -1;
    if (next < 0) return;
    event.preventDefault();
    items[next]?.focus();
  });
  menu.addEventListener('focusout', (event) => {
    const to = event.relatedTarget as Node | null;
    if (to && !menu.contains(to) && to !== headingButton) closeMenu(false);
  });
  window.addEventListener('resize', () => closeMenu(false));

  // ── Buttons ──
  for (const entry of LAYOUT) {
    if (entry === '|') {
      const sep = document.createElement('span');
      sep.className = 'toolbar-sep';
      sep.setAttribute('role', 'separator');
      sep.setAttribute('aria-orientation', 'vertical');
      host.append(sep);
    } else if (entry === 'heading') {
      host.append(headingButton);
      controls.push(headingButton);
    } else {
      const button = newButton('toolbar-button', GLYPHS[entry] ?? entry);
      button.dataset.format = entry;
      button.setAttribute('aria-label', command(entry).label);
      button.setAttribute('aria-pressed', 'false');
      describe(button, entry);
      button.addEventListener('click', () => run(entry));
      host.append(button);
      controls.push(button);
      commandButtons.set(entry, button);
    }
  }

  // ── Pressed / unavailable state ──
  let refreshTimer: number | undefined;
  const sync = (): void => {
    refreshTimer = undefined;
    if (host.hidden) return;
    const { state } = getView();
    for (const [id, button] of commandButtons) {
      const { available, active } = formatState(state, id);
      button.setAttribute('aria-disabled', String(!available));
      button.setAttribute('aria-pressed', String(active));
    }
    const { level, available } = headingState();
    headingButton.setAttribute('aria-disabled', String(!available));
    headingButton.toggleAttribute('data-active', level > 0);
    headingButton.querySelector('.toolbar-heading-level')!.textContent = level > 0 ? `H${level}` : 'H';
  };
  const refresh = (): void => {
    clearTimeout(refreshTimer);
    if (getView().state.doc.length > LARGE_DOC_CHARS) refreshTimer = window.setTimeout(sync, LARGE_DOC_REFRESH_MS);
    else sync();
  };

  // ── Overflow: fade the edges that have more buttons beyond them ──
  const updateFade = (): void => {
    const start = host.scrollLeft > 1;
    const end = host.scrollLeft + host.clientWidth < host.scrollWidth - 1;
    if (start || end) host.dataset.fade = start && end ? 'both' : start ? 'start' : 'end';
    else delete host.dataset.fade;
  };
  host.addEventListener('scroll', updateFade, { passive: true });
  new ResizeObserver(updateFade).observe(host);

  // Roving tabindex: one tab stop for the toolbar, arrow keys move between controls.
  let active = 0;
  const syncTabStops = (): void => controls.forEach((c, i) => (c.tabIndex = i === active ? 0 : -1));
  syncTabStops();
  host.addEventListener('focusin', (event) => {
    const index = controls.indexOf(event.target as HTMLButtonElement);
    if (index >= 0 && index !== active) {
      active = index;
      syncTabStops();
    }
  });
  host.addEventListener('keydown', (event) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const here = controls.indexOf(event.target as HTMLButtonElement);
    if (here < 0) return;
    const count = controls.length;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (here + (event.key === 'ArrowRight' ? 1 : -1) + count) % count;
    event.preventDefault();
    controls[next]?.focus();
  });

  return {
    setEnabled(on) {
      host.hidden = !on;
      if (on) refresh();
      else closeMenu(false);
    },
    refresh,
  };
}
