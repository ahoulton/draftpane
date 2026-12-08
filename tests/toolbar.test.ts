import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { describe, expect, it } from 'vitest';
import { createToolbar } from '../src/toolbar';

function setup(text = 'word') {
  const host = document.createElement('div');
  document.body.append(host);
  const view = new EditorView({ state: EditorState.create({ doc: text, selection: { anchor: 0, head: text.length }, extensions: [markdown({ base: markdownLanguage })] }), parent: document.body });
  const toolbar = createToolbar(host, () => view);
  return { host, view, toolbar };
}

describe('formatting toolbar', () => {
  it('runs the shared command when a button is clicked', () => {
    const { host, view } = setup();
    host.querySelector<HTMLButtonElement>('[data-format="bold"]')!.click();
    expect(view.state.doc.toString()).toBe('**word**');
  });

  it('applies a heading from its button', () => {
    const { host, view } = setup();
    host.querySelector<HTMLButtonElement>('[data-format="heading2"]')!.click();
    expect(view.state.doc.toString()).toBe('## word');
  });

  it('labels every button with its shortcut', () => {
    const { host } = setup();
    const bold = host.querySelector<HTMLButtonElement>('[data-format="bold"]')!;
    expect(bold.title).toMatch(/^Bold \((Ctrl\+B|⌘B)\)$/);
    expect(bold.getAttribute('aria-label')).toBe(bold.title);
  });

  it('hides and disables controls when not enabled', () => {
    const { host, toolbar } = setup();
    toolbar.setEnabled(false);
    expect(host.hidden).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('button')!.disabled).toBe(true);
    toolbar.setEnabled(true);
    expect(host.hidden).toBe(false);
  });

  it('has a single tab stop and moves with arrow keys', () => {
    const { host } = setup();
    const stops = [...host.querySelectorAll<HTMLElement>('button')].filter((e) => e.tabIndex === 0);
    expect(stops).toHaveLength(1);
    const first = stops[0]!;
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).not.toBe(first);
    expect(host.contains(document.activeElement)).toBe(true);
  });
});
