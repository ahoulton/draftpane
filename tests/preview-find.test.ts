import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FIND_OPTIONS } from '../src/find';
import { FIND_REFRESH_MS, type FindMemory } from '../src/find-panel';
import { MATH_MARK, MATH_MARK_ATTR } from '../src/math-mark';
import { PreviewFind, flatPosition, indexPreview, previewPlaceholder, rangeFor } from '../src/preview-find';

function html(markup: string): HTMLElement {
  const root = document.createElement('article');
  root.innerHTML = markup;
  document.body.append(root);
  return root;
}

/** KaTeX output as the renderer inserts it: marked as the app's own. */
const math = (inner: string) => `<span class="katex" ${MATH_MARK_ATTR}="${MATH_MARK}">${inner}</span>`;

const text = (markup: string) => indexPreview(html(markup)).state.doc.toString();

const finders: PreviewFind[] = [];

function setup(markup: string, options: Partial<FindMemory['options']> = {}) {
  const preview = html(markup);
  const host = document.createElement('div');
  document.body.append(host);
  const memory: FindMemory = { options: { ...DEFAULT_FIND_OPTIONS, ...options }, replaceOpen: false };
  const find = new PreviewFind(preview, host, memory);
  finders.push(find);
  const input = () => host.querySelector<HTMLInputElement>('.find-input')!;
  const type = (value: string) => {
    input().value = value;
    input().dispatchEvent(new Event('input'));
  };
  const count = () => host.querySelector('.find-count')?.textContent;
  const key = (init: KeyboardEventInit) => input().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  return { preview, host, memory, find, input, type, count, key };
}

afterEach(() => {
  for (const find of finders.splice(0)) find.close();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('indexPreview', () => {
  it('collapses whitespace and breaks lines between blocks', () => {
    expect(text('<h1>Title</h1>\n<p>Some   <strong>bold</strong>\n text</p><ul><li>one</li><li>two</li></ul>')).toBe('Title\nSome bold text\none\ntwo\n');
  });

  it('breaks at <br> and table cells, and keeps <pre> whitespace', () => {
    expect(text('<p>a<br>\nb</p><table><tr><td>x</td><td>y</td></tr></table><pre><code>  1\n  2</code></pre>')).toBe('a\nb\nx\ny\n  1\n  2\n');
  });

  it('keeps positions one-to-one with carriage returns in <pre>', () => {
    const index = indexPreview(html('<pre>a\r\nb\rc</pre>'));
    expect(index.state.doc.toString()).toBe('a\nb\nc\n');
    expect(index.nodeOf.length).toBe(index.state.doc.length);
  });

  it('leaves out math, hidden content and the empty-preview placeholder', () => {
    expect(text(`<p>x ${math('<span>mathml</span>')} y</p><p hidden>secret</p><script>z</script>`)).toBe('x \ny\n');
    expect(text('<p>a<span hidden>b</span>c</p>')).toBe('ac\n');
    const root = html('');
    root.append(previewPlaceholder('Nothing to read yet.'));
    expect(indexPreview(root).state.doc.toString()).toBe('');
  });

  it('searches author content that happens to use the placeholder or KaTeX classes', () => {
    expect(text('<p class="preview-empty">Notes</p>')).toBe('Notes\n');
    expect(text('<p>a <span class="katex">mine</span></p>')).toBe('a mine\n');
    expect(text(`<p>a <span class="katex" ${MATH_MARK_ATTR}="guess">mine</span></p>`)).toBe('a mine\n');
  });

  it('indexes only the summary of a closed <details>', () => {
    expect(text('<details><summary>Title</summary>\nhidden text\n<p>more</p></details><p>after</p>')).toBe('Title\nafter\n');
    expect(text('<details open><summary>Title</summary>\nshown\n</details>')).toBe("Title\nshown \n");
    expect(text('<details>loose only</details><p>x</p>')).toBe('x\n');
  });

  it('keeps one break per <br>, so blank lines survive', () => {
    expect(text('<p>a<br><br>b<br></p><p>c</p>')).toBe('a\n\nb\nc\n');
  });

  it('makes math, images and other unsearched content a boundary', () => {
    expect(text(`<p>foo${math('<span>x</span>')}bar</p>`)).toBe('foo\nbar\n');
    expect(text('<p>foo<img alt="">bar</p>')).toBe('foo\nbar\n');
    expect(text('<p><img alt="">foo</p>')).toBe('foo\n');
  });

  it('keeps a block boundary after the real newline that ends a code block', () => {
    expect(text('<pre><code>a\n</code></pre><p>b</p>')).toBe('a\n\nb\n');
  });

  it('maps matches back to DOM ranges across inline elements', () => {
    const index = indexPreview(html('<p>foo <em>bar</em> baz</p>'));
    const range = rangeFor(index, { from: 2, to: 6 })!;
    expect(range.toString()).toBe('o ba');
  });

  it('maps DOM boundary points back to text positions', () => {
    const root = html('<p>a  <b>bc</b></p>');
    const index = indexPreview(root);
    const b = root.querySelector('b')!.firstChild!;
    expect(flatPosition(index, b, 0)).toBe(2);
    expect(flatPosition(index, b, 2)).toBe(4);
    expect(flatPosition(index, root, 0)).toBeNull();
  });

  it('has no range for a match made only of inserted breaks', () => {
    const index = indexPreview(html('<p>a</p><p>b</p>'));
    expect(rangeFor(index, { from: 1, to: 2 })).toBeNull();
  });
});

describe('PreviewFind', () => {
  it('opens find only, focused, and counts matches', () => {
    const { find, host, type, count, input } = setup('<p>foo bar</p><p>foo</p>');
    find.open();
    expect(find.isOpen).toBe(true);
    expect(document.activeElement).toBe(input());
    expect(host.querySelector<HTMLElement>('.find-replace-row')!.hidden).toBe(true);
    expect(host.querySelector<HTMLElement>('.find-toggle-replace')!.hidden).toBe(true);
    type('foo');
    expect(count()).toBe('1 of 2');
  });

  it('steps with Enter, Shift+Enter and step(), wrapping', () => {
    const { find, type, count, key } = setup('<p>a a a</p>');
    find.open();
    type('a');
    key({ key: 'Enter' });
    expect(count()).toBe('2 of 3');
    find.step(1);
    find.step(1);
    expect(count()).toBe('1 of 3');
    key({ key: 'Enter', shiftKey: true });
    expect(count()).toBe('3 of 3');
  });

  it('never matches across blocks or inside math', () => {
    const { find, type, count } = setup(`<p>end</p><p>start</p><p>${math('end start')}</p>`);
    find.open();
    type('end start');
    expect(count()).toBe('No results');
    type('end\\nstart');
    expect(count()).toBe('No results');
  });

  it('never lets a regex run across a block or <br> break, but matches real newlines in <pre>', () => {
    const { find, type, count } = setup('<p>end</p><p>start</p><p>a<br>b</p><pre>x\ny</pre>', { regexp: true });
    find.open();
    type('end\\nstart');
    expect(count()).toBe('No results');
    type('end\\sstart');
    expect(count()).toBe('No results');
    type('a\\nb');
    expect(count()).toBe('No results');
    type('x\\ny');
    expect(count()).toBe('1 of 1');
  });

  it('never matches across math or from a code block into the next block', () => {
    const { find, type, count } = setup(`<p>foo${math('<span>x</span>')}bar</p><pre><code>a\n</code></pre><p>b</p>`, { regexp: true });
    find.open();
    type('foobar');
    expect(count()).toBe('No results');
    type('foo\\s*bar');
    expect(count()).toBe('No results');
    type('a\\n+b');
    expect(count()).toBe('No results');
    type('a\\n');
    expect(count()).toBe('1 of 1');
  });

  it('does not reseed from the selection it was opened with when Ctrl+F is pressed again', () => {
    const { find, preview, input, type, memory } = setup('<p>foo bar</p>');
    const textNode = preview.querySelector('p')!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 3);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    find.open();
    expect(input().value).toBe('foo');
    type('bar');
    find.open();
    expect(input().value).toBe('bar');
    expect(memory.options.search).toBe('bar');
    // A selection made since does reseed.
    const next = document.createRange();
    next.setStart(textNode, 4);
    next.setEnd(textNode, 6);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(next);
    document.dispatchEvent(new Event('selectionchange'));
    find.open();
    expect(input().value).toBe('ba');
  });

  it('ignores selection changes inside the find input', () => {
    const { find, preview, input, type } = setup('<p>foo bar</p>');
    const textNode = preview.querySelector('p')!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 3);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    find.open();
    type('bar');
    input().dispatchEvent(new Event('selectionchange', { bubbles: true }));
    find.open();
    expect(input().value).toBe('bar');
  });

  it('keeps a regex when reopened on a selection that is one of its matches', () => {
    const { find, preview, input, memory } = setup('<p>foo bar</p>', { regexp: true, search: 'foo|bar' });
    const textNode = preview.querySelector('p')!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 4);
    range.setEnd(textNode, 7);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    find.open();
    expect(input().value).toBe('foo|bar');
    expect(memory.options.search).toBe('foo|bar');
    range.setStart(textNode, 1);
    range.setEnd(textNode, 3);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    find.open();
    expect(input().value).toBe('oo');
  });

  it('supports regex mode per block, and flags invalid regexes', () => {
    const { find, type, count, host } = setup('<p>one</p><p>two</p>', { regexp: true });
    find.open();
    type('^t');
    expect(count()).toBe('1 of 1');
    type('(');
    expect(count()).toBe('Invalid regex');
    expect(host.querySelector('.find-input')!.getAttribute('aria-invalid')).toBe('true');
    type('\\n');
    expect(count()).toBe('No results');
  });

  it('shares the query with the editor through memory', () => {
    const { find, type, memory, input } = setup('<p>foo</p>', { search: 'old' });
    find.open();
    expect(input().value).toBe('old');
    type('foo');
    expect(memory.options.search).toBe('foo');
  });

  it('seeds from a single-line selection in the preview', () => {
    const { find, preview, input, count } = setup('<p>alpha beta alpha</p>');
    const range = document.createRange();
    range.setStart(preview.querySelector('p')!.firstChild!, 0);
    range.setEnd(preview.querySelector('p')!.firstChild!, 5);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    find.open();
    expect(input().value).toBe('alpha');
    expect(count()).toMatch(/of 2$/);
  });

  it('closes with Escape and restores focus', () => {
    const { find, host, key } = setup('<p>foo</p>');
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();
    find.open();
    key({ key: 'Escape' });
    expect(find.isOpen).toBe(false);
    expect(host.querySelector('.find-panel')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('toggles case, whole word and regex with Alt+C, Alt+W and Alt+R, by physical key', () => {
    const { find, host, memory, type, count, key } = setup('<p>Foo foo food</p>');
    find.open();
    type('foo');
    expect(count()).toBe('1 of 3');
    key({ key: 'ç', code: 'KeyC', altKey: true });
    expect(memory.options.caseSensitive).toBe(true);
    expect(count()).toBe('1 of 2');
    key({ key: '∑', code: 'KeyW', altKey: true });
    expect(memory.options.wholeWord).toBe(true);
    expect(count()).toBe('1 of 1');
    key({ key: 'r', code: 'KeyR', altKey: true });
    expect(memory.options.regexp).toBe(true);
    expect(host.querySelector('.find-option[aria-keyshortcuts="Alt+R"]')?.getAttribute('aria-pressed')).toBe('true');
    // Other modifiers leave the options alone.
    key({ key: 'c', code: 'KeyC', altKey: true, ctrlKey: true });
    expect(memory.options.caseSensitive).toBe(true);
  });

  it('closes with Escape pressed while reading the preview', () => {
    const { find, preview } = setup('<p>foo</p>');
    preview.tabIndex = -1;
    find.open();
    preview.focus();
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    preview.dispatchEvent(event);
    expect(find.isOpen).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(preview);
    // With find closed, Escape in the preview is left alone.
    const again = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    preview.dispatchEvent(again);
    expect(again.defaultPrevented).toBe(false);
  });

  it('re-indexes after the preview re-renders', async () => {
    vi.useFakeTimers();
    const { find, preview, type, count } = setup('<p>foo</p>');
    find.open();
    type('foo');
    expect(count()).toBe('1 of 1');
    preview.innerHTML = '<p>foo</p><p>foo</p>';
    await vi.advanceTimersByTimeAsync(FIND_REFRESH_MS);
    expect(count()).toBe('1 of 2');
  });

  it('selects a match once a preview that was still rendering when find opened is filled in', async () => {
    vi.useFakeTimers();
    const { find, preview, count } = setup('', { search: 'foo' });
    expect(preview.firstChild).toBeNull();
    find.open({ seed: false });
    expect(count()).toBe('No results');
    preview.innerHTML = '<p>foo</p><details><summary>s</summary><p>foo</p></details>';
    await vi.advanceTimersByTimeAsync(FIND_REFRESH_MS);
    expect(count()).toBe('1 of 1');
    // Later re-indexes keep the current match rather than moving again.
    preview.querySelector('details')!.open = true;
    await vi.advanceTimersByTimeAsync(FIND_REFRESH_MS);
    expect(count()).toBe('1 of 2');
  });

  it('does not move on a re-index when it opened on a rendered preview with no current match', async () => {
    vi.useFakeTimers();
    const { find, preview, count } = setup('<p>bar</p>', { search: 'foo' });
    find.open({ seed: false });
    expect(count()).toBe('No results');
    preview.innerHTML = '<p>foo</p>';
    await vi.advanceTimersByTimeAsync(FIND_REFRESH_MS);
    expect(count()).toBe('1 result');
  });

  it('opens when stepping while closed, and closing twice is harmless', () => {
    const { find } = setup('<p>foo</p>');
    find.step(1);
    expect(find.isOpen).toBe(true);
    find.close();
    find.close();
    expect(find.isOpen).toBe(false);
  });
});
