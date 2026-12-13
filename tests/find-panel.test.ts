import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, undo } from '@codemirror/commands';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FIND_OPTIONS } from '../src/find';
import { MarkdownEditor } from '../src/editor';
import { FIND_REFRESH_MS, LARGE_DOC, LARGE_DOC_INPUT_MS, PANEL_GAP, closeFind, panelOverlap, findReplace, findShortcut, isFindOpen, openFind, stepFind, type FindMemory } from '../src/find-panel';

const views: EditorView[] = [];

function setup(doc: string, { anchor = 0, head = anchor, readOnly = false, memory }: { anchor?: number; head?: number; readOnly?: boolean; memory?: FindMemory } = {}) {
  const mem: FindMemory = memory ?? { options: DEFAULT_FIND_OPTIONS, replaceOpen: false };
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [history(), findReplace(mem), ...(readOnly ? [EditorState.readOnly.of(true)] : [])],
    }),
  });
  views.push(view);
  const q = <T extends Element>(s: string) => view.dom.querySelector<T>(s);
  const inputs = () => [...view.dom.querySelectorAll<HTMLInputElement>('.find-input')];
  const type = (el: HTMLInputElement, value: string) => {
    el.value = value;
    el.dispatchEvent(new Event('input'));
  };
  const key = (el: Element, init: KeyboardEventInit) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const count = () => q('.find-count')?.textContent;
  const selection = () => [view.state.selection.main.from, view.state.selection.main.to];
  return { view, mem, q, inputs, type, key, count, selection };
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.useRealTimers();
});

describe('find panel', () => {
  it('opens with an accessible search form and focuses the find input', () => {
    const { view, q, inputs } = setup('foo');
    expect(q('.find-panel')).toBeNull();
    openFind(view);
    expect(q('.find-panel')?.getAttribute('role')).toBe('search');
    expect(document.activeElement).toBe(inputs()[0]);
    expect(inputs()[0]!.getAttribute('aria-label')).toBe('Find');
    for (const button of view.dom.querySelectorAll('.find-panel button')) expect(button.getAttribute('aria-label')).toBeTruthy();
  });

  it('finds as you type and shows the match count', () => {
    const { view, inputs, type, count, selection } = setup('foo bar foo', { anchor: 5 });
    openFind(view);
    type(inputs()[0]!, 'foo');
    expect(selection()).toEqual([8, 11]);
    expect(count()).toBe('2 of 2');
    expect(view.dom.querySelectorAll('.cm-find-match').length).toBe(2);
    expect(view.dom.querySelectorAll('.cm-find-match-current').length).toBe(1);
  });

  it('steps with Enter and Shift+Enter', () => {
    const { view, inputs, type, key, count } = setup('a a a');
    openFind(view);
    type(inputs()[0]!, 'a');
    expect(count()).toBe('1 of 3');
    key(inputs()[0]!, { key: 'Enter' });
    expect(count()).toBe('2 of 3');
    key(inputs()[0]!, { key: 'Enter', shiftKey: true });
    key(inputs()[0]!, { key: 'Enter', shiftKey: true });
    expect(count()).toBe('3 of 3');
  });

  it('ignores Enter while an IME is composing', () => {
    const { view, inputs, type, key, count } = setup('a a');
    openFind(view);
    type(inputs()[0]!, 'a');
    key(inputs()[0]!, { key: 'Enter', isComposing: true });
    expect(count()).toBe('1 of 2');
  });

  it('shows an error state for an invalid regex and does nothing', () => {
    const { view, q, inputs, type, key, count, selection } = setup('(a', { anchor: 1 });
    openFind(view);
    q<HTMLButtonElement>('.find-option[aria-label="Use regular expression"]')!.click();
    type(inputs()[0]!, '(a');
    expect(count()).toBe('Invalid regex');
    expect(inputs()[0]!.getAttribute('aria-invalid')).toBe('true');
    key(inputs()[0]!, { key: 'Enter' });
    expect(selection()).toEqual([1, 1]);
  });

  it('shows nothing for an empty query and "No results" when nothing matches', () => {
    const { view, inputs, type, count } = setup('abc');
    openFind(view);
    expect(count()).toBe('');
    type(inputs()[0]!, 'zz');
    expect(count()).toBe('No results');
  });

  it('toggles options with aria-pressed', () => {
    const { view, q, inputs, type, count } = setup('Foo foo');
    openFind(view);
    type(inputs()[0]!, 'foo');
    const caseButton = q<HTMLButtonElement>('.find-option[aria-label="Match case"]')!;
    expect(caseButton.getAttribute('aria-pressed')).toBe('false');
    caseButton.click();
    expect(caseButton.getAttribute('aria-pressed')).toBe('true');
    expect(count()).toBe('1 of 1');
  });

  it('toggles case, whole word and regex with Alt+C, Alt+W and Alt+R, and names them in the tooltips', () => {
    const { view, q, inputs, type, key, count } = setup('Foo foo food');
    openFind(view);
    type(inputs()[0]!, 'foo');
    expect(count()).toBe('1 of 3');
    key(inputs()[0]!, { key: 'ç', code: 'KeyC', altKey: true });
    expect(q('.find-option[aria-label="Match case"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(count()).toBe('1 of 2');
    key(inputs()[0]!, { key: 'w', code: 'KeyW', altKey: true });
    expect(count()).toBe('1 of 1');
    key(inputs()[0]!, { key: 'r', code: 'KeyR', altKey: true });
    expect(q('.find-option[aria-label="Use regular expression"]')?.getAttribute('aria-pressed')).toBe('true');
    key(inputs()[0]!, { key: 'c', code: 'KeyC', altKey: true, shiftKey: true });
    expect(q('.find-option[aria-label="Match case"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(q<HTMLButtonElement>('.find-option[aria-label="Match whole word"]')?.title).toMatch(/\((?:Alt\+|⌥)W\)$/);
  });

  it('closes with Escape and returns focus to the editor, keeping the selection', () => {
    const { view, inputs, type, key, q, selection } = setup('foo foo');
    openFind(view);
    type(inputs()[0]!, 'foo');
    key(inputs()[0]!, { key: 'Escape' });
    expect(q('.find-panel')).toBeNull();
    expect(view.hasFocus).toBe(true);
    expect(selection()).toEqual([0, 3]);
    expect(view.dom.querySelectorAll('.cm-find-match').length).toBe(0);
  });

  it('closes with Escape from the editor too', () => {
    const { view } = setup('foo');
    openFind(view);
    view.focus();
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
    expect(isFindOpen(view.state)).toBe(false);
  });

  it('seeds the query from a single-line selection', () => {
    const { view, inputs, count } = setup('foo bar foo', { anchor: 0, head: 3 });
    openFind(view);
    expect(inputs()[0]!.value).toBe('foo');
    expect(count()).toBe('1 of 2');
  });

  it('escapes the seed in regex mode, and ignores multi-line selections', () => {
    const regex = setup('a.b', { anchor: 0, head: 3, memory: { options: { ...DEFAULT_FIND_OPTIONS, regexp: true }, replaceOpen: false } });
    openFind(regex.view);
    expect(regex.inputs()[0]!.value).toBe('a\\.b');
    const multi = setup('a\nb', { anchor: 0, head: 3, memory: { options: { ...DEFAULT_FIND_OPTIONS, search: 'keep' }, replaceOpen: false } });
    openFind(multi.view);
    expect(multi.inputs()[0]!.value).toBe('keep');
  });

  it('keeps a regex when reopened on one of its own matches', () => {
    const { view, mem, inputs } = setup('Line 12', { memory: { options: { ...DEFAULT_FIND_OPTIONS, regexp: true }, replaceOpen: false } });
    openFind(view);
    inputs()[0]!.value = 'Line (\\d+)';
    inputs()[0]!.dispatchEvent(new Event('input'));
    openFind(view, true);
    expect(inputs()[0]!.value).toBe('Line (\\d+)');
    expect(mem.options.search).toBe('Line (\\d+)');
  });

  it('opens with a query changed elsewhere (the preview find) while it was closed', () => {
    const { view, mem, inputs, count } = setup('Line 12 Line 3');
    openFind(view);
    closeFind(view);
    // The preview's find writes straight to the shared memory.
    mem.options = { ...DEFAULT_FIND_OPTIONS, search: 'Line \\d+', regexp: true };
    openFind(view);
    expect(inputs()[0]!.value).toBe('Line \\d+');
    expect(mem.options).toMatchObject({ search: 'Line \\d+', regexp: true });
    expect(count()).toBe('2 results');
    closeFind(view);
    mem.options = { ...DEFAULT_FIND_OPTIONS, search: '3' };
    stepFind(view, 1);
    expect(inputs()[0]!.value).toBe('3');
  });

  it('keeps a remembered regex when opened on one of its matches', () => {
    const { view, mem, inputs } = setup('Line 12', { anchor: 0, head: 7 });
    mem.options = { ...DEFAULT_FIND_OPTIONS, search: 'Line \\d+', regexp: true };
    openFind(view);
    expect(inputs()[0]!.value).toBe('Line \\d+');
  });

  it('remembers the query for the next document', () => {
    const first = setup('foo');
    openFind(first.view);
    first.type(first.inputs()[0]!, 'foo');
    const second = setup('foo foo', { memory: first.mem });
    openFind(second.view);
    expect(second.inputs()[0]!.value).toBe('foo');
  });

  it('opens the replace row with replace and focuses it when there is a query', () => {
    const { view, q, inputs, type } = setup('foo');
    openFind(view);
    type(inputs()[0]!, 'foo');
    expect(q<HTMLElement>('.find-replace-row')!.hidden).toBe(true);
    openFind(view, true);
    expect(q<HTMLElement>('.find-replace-row')!.hidden).toBe(false);
    expect(q('.find-toggle-replace')!.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(inputs()[1]);
  });

  it('replaces with Enter and replaces all as one undo step', () => {
    const { view, inputs, type, key, q, count } = setup('foo foo foo');
    openFind(view, true);
    type(inputs()[0]!, 'foo');
    type(inputs()[1]!, 'x');
    key(inputs()[1]!, { key: 'Enter' });
    expect(view.state.doc.toString()).toBe('x foo foo');
    expect(count()).toBe('1 of 2');
    q<HTMLButtonElement>('.find-text-button[aria-label="Replace All"]')!.click();
    expect(view.state.doc.toString()).toBe('x x x');
    expect(count()).toBe('No results');
    undo(view);
    expect(view.state.doc.toString()).toBe('x foo foo');
  });

  it('hides replace on read-only documents', () => {
    const { view, q } = setup('foo', { readOnly: true });
    openFind(view, true);
    expect(q<HTMLElement>('.find-replace-row')!.hidden).toBe(true);
    expect(q<HTMLElement>('.find-toggle-replace')!.hidden).toBe(true);
  });

  it('recounts after edits once typing pauses', () => {
    vi.useFakeTimers();
    const { view, inputs, type, count } = setup('foo');
    openFind(view);
    type(inputs()[0]!, 'foo');
    expect(count()).toBe('1 of 1');
    view.dispatch({ changes: { from: 3, insert: ' foo' } });
    expect(count()).toBe('1 of 1');
    vi.advanceTimersByTime(FIND_REFRESH_MS);
    expect(count()).toBe('1 of 2');
  });

  it('waits for typing to pause in large documents, and Enter applies the pending query', () => {
    vi.useFakeTimers();
    const doc = 'a'.repeat(LARGE_DOC) + ' foo foo';
    const { view, inputs, key, count, selection } = setup(doc);
    openFind(view);
    const input = inputs()[0]!;
    input.value = 'foo';
    input.dispatchEvent(new Event('input'));
    expect(count()).toBe('');
    vi.advanceTimersByTime(LARGE_DOC_INPUT_MS);
    expect(count()).toBe('1 of 2');
    input.value = 'fo';
    input.dispatchEvent(new Event('input'));
    key(input, { key: 'Enter' });
    expect(selection()).toEqual([LARGE_DOC + 5, LARGE_DOC + 7]);
    expect(count()).toBe('2 of 2');
    expect(input.value).toBe('fo');
  });

  it('opens the panel when stepping while closed, and closes cleanly', () => {
    const { view } = setup('foo');
    expect(stepFind(view, 1)).toBe(true);
    expect(isFindOpen(view.state)).toBe(true);
    expect(closeFind(view)).toBe(true);
    expect(closeFind(view)).toBe(false);
  });
});

describe('MarkdownEditor find', () => {
  it('keeps the panel, query and focus when another document loads', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const editor = new MarkdownEditor(host, () => {});
    views.push(editor.view);
    editor.load('foo');
    editor.openFind();
    const input = () => host.querySelector<HTMLInputElement>('.find-input')!;
    input().value = 'foo';
    input().dispatchEvent(new Event('input'));
    editor.load('foo foo');
    expect(isFindOpen(editor.view.state)).toBe(true);
    expect(input().value).toBe('foo');
    expect(document.activeElement).toBe(input());
    expect(host.querySelector('.find-count')!.textContent).toBe('2 results');
    editor.closeFind();
    editor.load('bar');
    expect(isFindOpen(editor.view.state)).toBe(false);
  });

  it('keeps a query still waiting to apply when a large document is replaced', () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    document.body.append(host);
    const editor = new MarkdownEditor(host, () => {});
    views.push(editor.view);
    editor.load('a'.repeat(LARGE_DOC + 1));
    editor.openFind();
    const input = () => host.querySelector<HTMLInputElement>('.find-input')!;
    input().value = 'typed';
    input().dispatchEvent(new Event('input'));
    editor.load('typed text');
    expect(input().value).toBe('typed');
    expect(host.querySelector('.find-count')!.textContent).toBe('1 result');
    vi.advanceTimersByTime(LARGE_DOC_INPUT_MS);
    expect(input().value).toBe('typed');
    expect(isFindOpen(editor.view.state)).toBe(true);
  });
});

describe('floating panel', () => {
  const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

  it('reserves the covered height plus a gap only when the panel covers the text area', () => {
    const scroller = box(200, 100, 900, 700);
    expect(panelOverlap(box(600, 90, 1000, 140), scroller)).toBe(40 + PANEL_GAP);
    expect(panelOverlap(box(600, 90, 1000, 140.2), scroller)).toBe(41 + PANEL_GAP);
    expect(panelOverlap(box(950, 90, 1300, 140), scroller)).toBe(0);
    expect(panelOverlap(box(600, 20, 1000, 90), scroller)).toBe(0);
    expect(panelOverlap(box(0, 0, 0, 0), scroller)).toBe(0);
  });

  it('places the panel in the host and reserves its overlap above the text and as a scroll margin', async () => {
    const host = document.createElement('div');
    const parent = document.createElement('div');
    document.body.append(parent, host);
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc: 'foo', extensions: [findReplace({ options: DEFAULT_FIND_OPTIONS, replaceOpen: false }, host)] }),
    });
    views.push(view);
    const rect = (r: ReturnType<typeof box>) => () => ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => r }) as DOMRect;
    view.scrollDOM.getBoundingClientRect = rect(box(200, 100, 900, 700));
    view.contentDOM.getBoundingClientRect = rect(box(200, 100, 900, 700));
    openFind(view);
    const panel = host.querySelector<HTMLElement>('.find-panel')!;
    expect(panel).not.toBeNull();
    expect(view.dom.querySelector('.find-panel')).toBeNull();
    panel.getBoundingClientRect = rect(box(600, 90, 1000, 140));
    window.dispatchEvent(new Event('resize'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.dom.style.getPropertyValue('--find-overlap')).toBe(`${40 + PANEL_GAP}px`);
    const margins = view.state.facet(EditorView.scrollMargins).map((f) => f(view)).filter(Boolean);
    expect(margins).toContainEqual({ top: 40 + PANEL_GAP });
    closeFind(view);
    expect(view.dom.style.getPropertyValue('--find-overlap')).toBe('');
    expect(host.querySelector('.find-panel')).toBeNull();
  });

  it('measures against the centred text column, not the full-width scroller', () => {
    const host = document.createElement('div');
    const parent = document.createElement('div');
    document.body.append(parent, host);
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc: 'foo', extensions: [findReplace({ options: DEFAULT_FIND_OPTIONS, replaceOpen: false }, host)] }),
    });
    views.push(view);
    const rect = (left: number, top: number, right: number, bottom: number) => (): DOMRect =>
      ({ left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top, toJSON: () => ({}) }) as DOMRect;
    view.scrollDOM.getBoundingClientRect = rect(0, 100, 1600, 700);
    view.contentDOM.getBoundingClientRect = rect(0, 100, 1600, 700);
    view.contentDOM.style.paddingLeft = '440px';
    view.contentDOM.style.paddingRight = '440px';
    openFind(view);
    const panel = host.querySelector<HTMLElement>('.find-panel')!;
    panel.getBoundingClientRect = rect(1200, 90, 1590, 140);
    // Resizing requests a measure; `view.measure()` runs it now instead of on the next frame.
    window.dispatchEvent(new Event('resize'));
    view.measure();
    expect(view.dom.style.getPropertyValue('--find-overlap')).toBe('');
    view.contentDOM.style.paddingRight = '300px';
    window.dispatchEvent(new Event('resize'));
    view.measure();
    expect(view.dom.style.getPropertyValue('--find-overlap')).toBe(`${40 + PANEL_GAP}px`);
  });
});

describe('findShortcut', () => {
  const ev = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);
  it('maps Windows and Linux shortcuts', () => {
    expect(findShortcut(ev({ key: 'f', ctrlKey: true }), false)).toBe('find');
    expect(findShortcut(ev({ key: 'F', ctrlKey: true }), false)).toBe('find');
    expect(findShortcut(ev({ key: 'h', ctrlKey: true }), false)).toBe('replace');
    expect(findShortcut(ev({ key: 'F3' }), false)).toBe('next');
    expect(findShortcut(ev({ key: 'F3', shiftKey: true }), false)).toBe('previous');
    expect(findShortcut(ev({ key: 'g', ctrlKey: true }), false)).toBe('next');
    expect(findShortcut(ev({ key: 'G', ctrlKey: true, shiftKey: true }), false)).toBe('previous');
  });

  it('maps macOS shortcuts, leaving Cmd+H to the system', () => {
    expect(findShortcut(ev({ key: 'f', metaKey: true }), true)).toBe('find');
    expect(findShortcut(ev({ key: 'ƒ', code: 'KeyF', metaKey: true, altKey: true }), true)).toBe('replace');
    expect(findShortcut(ev({ key: 'h', metaKey: true }), true)).toBeNull();
    expect(findShortcut(ev({ key: 'f', ctrlKey: true }), true)).toBeNull();
  });

  it('ignores other combinations', () => {
    expect(findShortcut(ev({ key: 'f', ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(findShortcut(ev({ key: 'f', ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(findShortcut(ev({ key: 'f', metaKey: true }), false)).toBeNull();
    expect(findShortcut(ev({ key: 'F3', ctrlKey: true }), false)).toBeNull();
    expect(findShortcut(ev({ key: 'f' }), false)).toBeNull();
    expect(findShortcut(ev({ key: 'f', ctrlKey: true, isComposing: true }), false)).toBeNull();
  });
});
