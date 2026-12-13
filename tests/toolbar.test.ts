import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { afterEach, describe, expect, it } from 'vitest';
import { createToolbar } from '../src/toolbar';

function setup(text = 'word', anchor = 0, head = text.length) {
  const host = document.createElement('div');
  document.body.append(host);
  const view = new EditorView({ state: EditorState.create({ doc: text, selection: { anchor, head }, extensions: [markdown({ base: markdownLanguage })] }), parent: document.body });
  const toolbar = createToolbar(host, () => view);
  return { host, view, toolbar };
}

const button = (host: HTMLElement, id: string) => host.querySelector<HTMLButtonElement>(`[data-format="${id}"]`)!;
const headingButton = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
const menuItem = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((item) => item.textContent?.startsWith(name))!;
const key = (target: HTMLElement, key: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

afterEach(() => document.body.replaceChildren());

describe('formatting toolbar', () => {
  it('runs the shared command when a button is clicked', () => {
    const { host, view } = setup();
    button(host, 'bold').click();
    expect(view.state.doc.toString()).toBe('**word**');
  });

  it('names buttons without the shortcut, which goes in the tooltip and aria-keyshortcuts', () => {
    const { host } = setup();
    const bold = button(host, 'bold');
    expect(bold.getAttribute('aria-label')).toBe('Bold');
    expect(bold.title).toMatch(/^Bold \((Ctrl\+B|⌘B)\)$/);
    expect(bold.getAttribute('aria-keyshortcuts')).toMatch(/^(Control|Meta)\+B$/);
    expect(host.querySelector('[role="separator"]')!.getAttribute('aria-orientation')).toBe('vertical');
  });

  it('hides when not enabled', () => {
    const { host, toolbar } = setup();
    toolbar.setEnabled(false);
    expect(host.hidden).toBe(true);
    toolbar.setEnabled(true);
    expect(host.hidden).toBe(false);
  });

  it('has a single tab stop and moves with arrow keys', () => {
    const { host } = setup();
    const stops = [...host.querySelectorAll<HTMLElement>('button')].filter((e) => e.tabIndex === 0);
    expect(stops).toHaveLength(1);
    const first = stops[0]!;
    first.focus();
    key(first, 'ArrowRight');
    expect(document.activeElement).not.toBe(first);
    expect(host.contains(document.activeElement)).toBe(true);
  });

  it('presses buttons whose format is applied at the cursor', () => {
    const { host, toolbar } = setup('**word** and *more*', 4, 4);
    toolbar.refresh();
    expect(button(host, 'bold').getAttribute('aria-pressed')).toBe('true');
    expect(button(host, 'italic').getAttribute('aria-pressed')).toBe('false');
    expect(button(host, 'bold').getAttribute('aria-disabled')).toBe('false');
  });

  it('marks commands that would do nothing as unavailable', () => {
    const { host, toolbar } = setup('```\ncode\n```', 6, 6);
    toolbar.refresh();
    expect(button(host, 'bold').getAttribute('aria-disabled')).toBe('true');
    expect(button(host, 'bulletList').getAttribute('aria-disabled')).toBe('true');
    expect(headingButton(host).getAttribute('aria-disabled')).toBe('true');
  });

  it('applies and removes headings from the heading menu', () => {
    const { host, view, toolbar } = setup();
    const heading = headingButton(host);
    heading.click();
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    menuItem('Heading 2').click();
    expect(view.state.doc.toString()).toBe('## word');
    expect(heading.getAttribute('aria-expanded')).toBe('false');

    toolbar.refresh();
    expect(heading.textContent).toContain('H2');
    heading.click();
    expect(menuItem('Heading 2').getAttribute('aria-checked')).toBe('true');
    // Choosing the current level keeps it.
    menuItem('Heading 2').click();
    expect(view.state.doc.toString()).toBe('## word');
    heading.click();
    menuItem('Paragraph').click();
    expect(view.state.doc.toString()).toBe('word');
  });

  it('opens the heading menu from the keyboard and closes it with Escape', () => {
    const { host } = setup();
    const heading = headingButton(host);
    heading.focus();
    key(heading, 'ArrowDown');
    expect(document.activeElement).toBe(menuItem('Paragraph'));
    key(menuItem('Paragraph'), 'ArrowDown');
    expect(document.activeElement).toBe(menuItem('Heading 1'));
    key(menuItem('Heading 1'), 'End');
    expect(document.activeElement).toBe(menuItem('Heading 6'));
    key(menuItem('Heading 6'), 'Escape');
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(heading);
  });
});
