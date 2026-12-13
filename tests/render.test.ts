// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { anchorTarget, headingSlug, renderMarkdown } from '../src/render';
import { MATH_MARK_ATTR, isMarkedMath } from '../src/math-mark';

/** Rendered HTML without the scroll-sync `data-line` attributes, for structural assertions. */
async function render(source: string): Promise<string> {
  return (await renderMarkdown(source)).replace(/ data-line="\d+"/g, '');
}

function fragment(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

describe('renderMarkdown', () => {
  it('renders headings, emphasis and code', async () => {
    const html = await render('# Title\n\nSome *emphasis* and `code`.');
    expect(html).toContain('<h1 id="user-content-title">Title</h1>');
    expect(html).toContain('<em>emphasis</em>');
    expect(html).toContain('<code>code</code>');
  });

  it('keeps single newlines as line breaks in paragraphs and list items', async () => {
    const paragraph = await render('Line 1\nLine 2\nLine 3\nLine 4');
    expect(paragraph).toMatch(/<p>Line 1<br>\s*Line 2<br>\s*Line 3<br>\s*Line 4<\/p>/);
    const list = await render('- Line 1\nLine 2\n- item\n  Line 3\n  Line 4');
    expect(list).toMatch(/<li>Line 1<br>\s*Line 2<\/li>/);
    expect(list).toMatch(/<li>item<br>\s*Line 3<br>\s*Line 4<\/li>/);
  });

  it('does not double explicit hard breaks', async () => {
    expect((await render('Line 1  \nLine 2\\\nLine 3')).match(/<br>/g)).toHaveLength(2);
  });

  it('strips script tags from inline HTML', async () => {
    const html = await render('safe\n\n<script>alert(1)</script>');
    expect(html).not.toContain('<script');
    expect(html).toContain('safe');
  });

  it('does not emit javascript: link hrefs', async () => {
    const html = await render('[click](javascript:alert(1))');
    expect(html).not.toContain('href');
  });

  it('adds target=_blank and rel to external links but not anchors', async () => {
    const html = await render('[site](https://example.com) and [top](#top)');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('href="#top"');
    const anchor = /<a href="#top"[\s\S]*?<\/a>/.exec(html)![0]!;
    expect(anchor).not.toContain('target');
  });

  it('renders GFM tables', async () => {
    const html = await render('| a | b |\n| - | - |\n| 1 | 2 |');
    expect(html).toContain('<table>');
    expect(html).toContain('<th>a</th>');
    expect(html).toContain('<td>2</td>');
  });

  it('renders task lists as clickable checkboxes labelled by the item text', async () => {
    const root = fragment(await renderMarkdown('Intro\n\n- [ ] open\n- [x] done *now*\n  - [X] nested\n\n1. [ ] numbered'));
    const boxes = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((box) => [box.dataset.taskLine, box.checked, box.disabled])).toEqual([
      ['2', false, false],
      ['3', true, false],
      ['4', true, false],
      ['6', false, false],
    ]);
    const label = boxes[1]!.closest('label');
    expect(label?.textContent).toBe(' done now');
    expect(label?.contains(root.querySelector('ul ul'))).toBe(false);
    expect(root.querySelectorAll('.task-list-item')).toHaveLength(4);
    expect(root.textContent).not.toContain('[ ] open');
  });

  it('does not treat inline brackets as tasks outside list items', async () => {
    const html = await render('A [x] in running text.');
    expect(html).toContain('[x]');
    expect(html).not.toContain('task-list-item');
  });

  it('renders code blocks without HTML processing', async () => {
    const html = await render('```\n<div>raw</div>\n```');
    expect(html).toContain('&lt;div&gt;');
  });

  it('renders inline and display LaTeX math with KaTeX', async () => {
    const html = await render('Energy is $E = mc^2$.\n\n$$\n\\frac{a}{b}\n$$');
    expect(html).toContain('class="katex"');
    expect(html).toContain('class="katex-display"');
    expect(html).toContain('<math');
  });

  it('marks its own math output so preview find can tell it from author HTML', async () => {
    const root = document.createElement('div');
    root.innerHTML = await render(`Inline $x$ and <span class="katex" ${MATH_MARK_ATTR}="guess">forged</span>\n\n$$\ny\n$$`);
    const marked = [...root.querySelectorAll(`[${MATH_MARK_ATTR}]`)].filter(isMarkedMath);
    expect(marked.map((el) => el.className)).toEqual(['katex', 'katex-display']);
  });

  it('leaves invalid math unmarked, since its source is shown as text', async () => {
    const root = document.createElement('div');
    root.innerHTML = await render('Bad $\\frac{$ here');
    const error = root.querySelector('.katex-error');
    expect(error).not.toBeNull();
    expect(isMarkedMath(error!)).toBe(false);
  });

  it('renders single-line display math blocks', async () => {
    const html = await render('$$x^2 + y^2 = z^2$$');
    expect(html).toContain('class="katex-display"');
  });

  it('does not treat currency values or code as LaTeX math', async () => {
    const html = await render('Costs $5 and $10, range $5-$10, code `$x$`.');
    expect(html).not.toContain('class="katex"');
    expect(html).toContain('$5 and $10');
    expect(html).toContain('<code>$x$</code>');
  });

  it('supports document-scoped LaTeX macro definitions without leaking between renders', async () => {
    const withMacro = await render('$$\\newcommand{\\myVec}{\\mathbf{v}}$$\n\n$\\myVec \\in \\mathbb{R}^3$');
    expect(withMacro).toContain('class="katex"');
    expect(withMacro).not.toContain('#cc0000');

    const withoutMacro = await render('$\\myVec$');
    expect(withoutMacro).toContain('#cc0000');
  });

  it('safely escapes or blocks XSS payloads inside LaTeX math', async () => {
    const html = await render('$\\text{<script>alert(1)</script>}$ and $\\href{javascript:alert(1)}{click}$');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('href="javascript:');
  });

  it('renders concise variable definitions as definition lists with math', async () => {
    const html = await render('$F$\n: force (N)\n$m$\n: mass (kg)');
    expect(html).toContain('<dl>');
    expect(html).toContain('<dt>');
    expect(html).toContain('<dd>force (N)</dd>');
    expect(html).toContain('<dd>mass (kg)</dd>');
    expect(html).toContain('class="katex"');
  });

  it('handles many unclosed $$ paragraphs without quadratic rescanning', async () => {
    const source = Array.from({ length: 2000 }, (_, i) => `$$x_${i}`).join('\n\n');
    const start = performance.now();
    const html = await render(source);
    const elapsedMs = performance.now() - start;
    expect(html).toContain('$$x_0');
    expect(elapsedMs).toBeLessThan(500);
  });

  it('does not let an unclosed $$ in a blockquote suppress later display math blocks', async () => {
    const html = await render('> $$unclosed\n\n$$\n\\frac{1}{2}\n$$');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('$$unclosed');
    expect(html).toContain('class="katex-display"');
  });

  describe('tag-like text without a closing tag', () => {
    it('shows unclosed tags on their own lines as text instead of hiding them', async () => {
      const html = await render('<one>\ntwo\n<three>');
      expect(html).toBe('<p>&lt;one&gt;<br>\ntwo<br>\n&lt;three&gt;</p>\n');
    });

    it('shows an unclosed inline tag as text', async () => {
      expect(await render('a <one> b')).toBe('<p>a &lt;one&gt; b</p>\n');
    });

    it('still parses Markdown after an unclosed tag line', async () => {
      const html = await render('<note>\n**bold** and *em*');
      expect(html).toContain('&lt;note&gt;');
      expect(html).toContain('<strong>bold</strong>');
      expect(html).toContain('<em>em</em>');
    });

    it('treats a tag as unclosed when its closing tag only appears before it', async () => {
      const html = await render('<x>a</x>\n\nthen <x> later');
      expect(html).toContain('then &lt;x&gt; later');
    });

    it('keeps a stray tag as text when a separate matching pair follows it', async () => {
      const html = await render('<x>\n\nlater <x>a</x>');
      expect(html).toContain('<p>&lt;x&gt;</p>');
      const inline = await render('a <b> stray and <b>bold</b>');
      expect(inline).toContain('a &lt;b&gt; stray and <b>bold</b>');
    });

    it('ignores tag-like text in code spans and fences when pairing', async () => {
      const span = await render('a <span>b `<span>` c</span>');
      expect(span).toContain('<span>b <code>&lt;span&gt;</code> c</span>');
      const fence = await render('<div>\n\n```\n<div>\n```\n\n</div>');
      expect(fence).toContain('<div>');
      expect(fence).toContain('&lt;div&gt;');
      expect(await render('```\n</x>\n```\n\n<x> stray')).toContain('&lt;x&gt; stray');
    });

    it('ignores closing tags inside fences nested in lists and quotes, and inside HTML comments', async () => {
      for (const source of [
        '<x>\n\n- ~~~\n  </x>\n  ~~~',
        '<x>\n\n> ~~~\n> </x>\n> ~~~',
        '<x>\n\n- ```\n  </x>\n  ```',
        '<x>\n\n<!-- </x> -->',
      ]) {
        expect(await render(source), source).toContain('&lt;x&gt;');
      }
    });

    it('ignores escaped tags and mismatched fence closers when pairing', async () => {
      expect(await render('<span>text \\<span></span>')).toBe('<p><span>text &lt;span&gt;</span></p>\n');
      expect(await render('<x>\n\n```\n```~\n</x>\n```')).toContain('&lt;x&gt;');
    });

    it('treats an own-line unclosed tag followed by Markdown as text, even inside a list', async () => {
      const html = await render('- <note>\n  **bold**');
      expect(html).toContain('&lt;note&gt;');
      expect(html).toContain('<strong>bold</strong>');
    });

    it('keeps block syntax after an unclosed own-line tag', async () => {
      const html = await render('<note>\n- one\n- two');
      expect(html).toContain('&lt;note&gt;');
      expect(html).toContain('<ul>');
      expect(html).toContain('<li>one</li>');
      const quote = await render('<note>\n> quoted');
      expect(quote).toContain('<blockquote>');
    });

    it('ignores tag-like text inside script, style and pre content when pairing', async () => {
      const html = await render('<x>\n\n<pre>\n</x>\n</pre>');
      expect(html).toContain('&lt;x&gt;');
      expect(html).toContain('<pre>');
      expect(await render('<x>\n\n<script>\n</x>\n</script>')).toContain('&lt;x&gt;');
    });

    it('pairs nested tags of the same name', async () => {
      expect(await render('a <span>b <span>c</span> d</span> e')).toContain('<span>b <span>c</span> d</span>');
    });

    it('treats param as a void element', async () => {
      expect(await render('a <param name="x"> b')).not.toContain('&lt;param');
    });

    it('keeps closed HTML blocks, including ones closed in a later paragraph', async () => {
      expect(await render('<div>\n\n**x**\n\n</div>')).toBe('<div>\n<p><strong>x</strong></p>\n</div>');
      const details = await render('<details>\n<summary>More</summary>\n\nBody\n\n</details>');
      expect(details).toContain('<details>');
      expect(details).toContain('<summary>More</summary>');
    });

    it('keeps closed inline HTML, matching the closing tag case-insensitively', async () => {
      expect(await render('press <kbd>Ctrl</kbd> now')).toContain('<kbd>Ctrl</kbd>');
      expect(await render('a <SPAN>b</span> c')).toContain('<span>b</span>');
    });

    it('keeps void and self-closed tags as HTML', async () => {
      expect(await render('x<br>y')).toBe('<p>x<br>y</p>\n');
      expect(await render('<img src="a.png" alt="a">')).toContain('<img src="a.png" alt="a">');
      expect(await render('a <hr/> b')).toContain('<hr>');
    });

    it('keeps code spans and fences literal', async () => {
      expect(await render('`<one>`')).toContain('<code>&lt;one&gt;</code>');
      expect(await render('```\n<one>\n```')).toContain('&lt;one&gt;');
    });

    it('shows unclosed dangerous tags as harmless text', async () => {
      const html = await render('<svg onload=alert(1)>\n\na <script>alert(1)');
      expect(html).not.toMatch(/<svg|<script/);
      expect(html).toContain('&lt;svg onload=alert(1)&gt;');
      expect(html).toContain('a &lt;script&gt;alert(1)');
    });

    it('handles many unclosed tags in a large document', async () => {
      const source = Array.from({ length: 2000 }, (_, i) => `<tag${i % 50}> line ${i}`).join('\n\n');
      const started = performance.now();
      const html = await render(source);
      expect(performance.now() - started).toBeLessThan(2000);
      expect(html).toContain('&lt;tag49&gt; line 1999');
    });

    it('indexes tags once per source even with many distinct names', async () => {
      const source = Array.from({ length: 5000 }, (_, i) => `<name${i}>`).join('\n');
      const started = performance.now();
      const html = await render(source);
      expect(performance.now() - started).toBeLessThan(2000);
      expect(html).toContain('&lt;name4999&gt;');
    });
  });
});

describe('source lines', () => {
  it('marks rendered blocks with their first source line', async () => {
    const root = fragment(await renderMarkdown('# Title\n\npara\ngraph\n\n- a\n- b\n\n> quote\n\n```\ncode\n```\n\n---\n\n| a |\n| - |\n| 1 |'));
    const lines = (selector: string) => [...root.querySelectorAll(selector)].map((el) => el.getAttribute('data-line'));
    expect(lines('h1')).toEqual(['0']);
    expect(lines('p')).toEqual(['2', '8']);
    expect(lines('ul')).toEqual(['5']);
    expect(lines('li')).toEqual(['5', '6']);
    expect(lines('blockquote')).toEqual(['8']);
    expect(lines('pre')).toEqual(['10']);
    expect(lines('hr')).toEqual(['14']);
    expect(lines('table')).toEqual(['16']);
  });

  it('keeps source lines for blocks re-parsed after an unclosed tag', async () => {
    const root = fragment(await renderMarkdown('intro\n\n<one>\n- item'));
    expect(root.querySelector('li')?.getAttribute('data-line')).toBe('3');
  });
});

describe('heading ids', () => {
  it('slugs headings GitHub style', () => {
    expect(headingSlug('Hello, World!')).toBe('hello-world');
    expect(headingSlug('  Café_au lait — 2nd  ')).toBe('café_au-lait--2nd');
    expect(headingSlug('What’s `new`?')).toBe('whats-new');
  });

  it('de-duplicates repeated headings and prefixes ids so they cannot clobber the document', async () => {
    const root = fragment(await renderMarkdown('# Notes\n\n## Notes\n\n### Notes\n\n# Location\n\n# `cookie` *body*\n\n# ???'));
    expect([...root.querySelectorAll('h1, h2, h3')].map((h) => h.id)).toEqual([
      'user-content-notes',
      'user-content-notes-1',
      'user-content-notes-2',
      'user-content-location',
      'user-content-cookie-body',
      '',
    ]);
  });

  it('resolves in-document links to the prefixed heading or a literal anchor', async () => {
    const root = fragment(await renderMarkdown('# Set up\n\n## Café\n\n<a name="legacy"></a>\n\ntext'));
    expect(anchorTarget(root, '#set-up')?.textContent).toBe('Set up');
    expect(anchorTarget(root, '#caf%C3%A9')?.textContent).toBe('Café');
    expect(anchorTarget(root, '#user-content-set-up')?.textContent).toBe('Set up');
    expect(anchorTarget(root, '#legacy')?.tagName).toBe('A');
    expect(anchorTarget(root, '#missing')).toBeNull();
    expect(anchorTarget(root, '#')).toBeNull();
  });
});

describe('underline tag', () => {
  it('keeps <u> through sanitization', async () => {
    expect(await render('a <u>b</u> c')).toContain('<u>b</u>');
  });
});
