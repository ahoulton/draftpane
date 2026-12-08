import type { EditorView } from '@codemirror/view';
import { FORMAT_COMMANDS, runFormat, shortcutLabel, type FormatId } from './format';

const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

/** Buttons in display order; a `|` starts a new group. Headings live in a select. */
const LAYOUT: readonly (FormatId | '|' | 'headings')[] = [
  'bold', 'italic', 'underline', 'strikethrough', 'code', '|',
  'link', '|',
  'headings', '|',
  'bulletList', 'numberedList', 'taskList', 'quote',
];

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

function option(label: string, value: string): HTMLOptionElement {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = label;
  return o;
}

function tooltip(id: FormatId): string {
  const command = FORMAT_COMMANDS.find((c) => c.id === id)!;
  return `${command.label} (${shortcutLabel(command.keys, MAC)})`;
}

/**
 * Builds the formatting toolbar inside `host`. Every action goes through `runFormat()`, the
 * same code the keyboard shortcuts use. Returns a setter that disables the toolbar while the
 * editor is read-only.
 */
export function createToolbar(host: HTMLElement, getView: () => EditorView): { setEnabled: (on: boolean) => void } {
  const controls: HTMLElement[] = [];
  const run = (id: FormatId): void => {
    const view = getView();
    runFormat(view, id);
    view.focus();
  };

  for (const entry of LAYOUT) {
    if (entry === '|') {
      const sep = document.createElement('span');
      sep.className = 'toolbar-sep';
      sep.setAttribute('role', 'separator');
      host.append(sep);
    } else if (entry === 'headings') {
      const select = document.createElement('select');
      select.className = 'toolbar-select';
      select.setAttribute('aria-label', 'Heading level');
      select.append(option('Heading', ''));
      for (let level = 1; level <= 6; level++) {
        const id = `heading${level}` as FormatId;
        const command = FORMAT_COMMANDS.find((c) => c.id === id)!;
        select.append(option(`${command.label} (${shortcutLabel(command.keys, MAC)})`, id));
      }
      select.addEventListener('change', () => {
        const id = select.value as FormatId | '';
        select.value = '';
        if (id) run(id);
      });
      host.append(select);
      controls.push(select);
    } else {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'toolbar-button';
      button.dataset.format = entry;
      const label = tooltip(entry);
      button.title = label;
      button.setAttribute('aria-label', label);
      button.innerHTML = GLYPHS[entry] ?? entry;
      // Keep the editor focused and its selection intact when clicking a button.
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => run(entry));
      host.append(button);
      controls.push(button);
    }
  }

  // Roving tabindex: one tab stop for the toolbar, arrow keys move between controls.
  let active = 0;
  const focusable = (): HTMLElement[] => controls.filter((c) => !(c as HTMLButtonElement).disabled);
  const syncTabStops = (): void => controls.forEach((c, i) => (c.tabIndex = i === active ? 0 : -1));
  syncTabStops();
  host.addEventListener('focusin', (event) => {
    const index = controls.indexOf(event.target as HTMLElement);
    if (index >= 0 && index !== active) {
      active = index;
      syncTabStops();
    }
  });
  host.addEventListener('keydown', (event) => {
    // A focused select keeps its own vertical and Home/End navigation through its options.
    if (event.target instanceof HTMLSelectElement && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const list = focusable();
    const here = list.indexOf(event.target as HTMLElement);
    if (here < 0) return;
    const next =
      event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : (here + (event.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length;
    event.preventDefault();
    list[next]?.focus();
  });

  return {
    setEnabled(on) {
      host.hidden = !on;
      for (const c of controls) (c as HTMLButtonElement | HTMLSelectElement).disabled = !on;
    },
  };
}
