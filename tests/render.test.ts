// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/render';

describe('renderMarkdown', () => {
  it('renders headings, emphasis and code', () => {
    const html = renderMarkdown('# Title\n\nSome *emphasis* and `code`.');
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<em>emphasis</em>');
    expect(html).toContain('<code>code</code>');
  });

  it('strips script tags from inline HTML', () => {
    const html = renderMarkdown('safe\n\n<script>alert(1)</script>');
    expect(html).not.toContain('<script');
    expect(html).toContain('safe');
  });

  it('does not emit javascript: link hrefs', () => {
    const html = renderMarkdown('[click](javascript:alert(1))');
    expect(html).not.toContain('href');
  });

  it('adds target=_blank and rel to external links but not anchors', () => {
    const html = renderMarkdown('[site](https://example.com) and [top](#top)');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('href="#top"');
    const anchor = /<a href="#top"[\s\S]*?<\/a>/.exec(html)![0]!;
    expect(anchor).not.toContain('target');
  });

  it('renders GFM tables', () => {
    const html = renderMarkdown('| a | b |\n| - | - |\n| 1 | 2 |');
    expect(html).toContain('<table>');
    expect(html).toContain('<th>a</th>');
    expect(html).toContain('<td>2</td>');
  });

  it('renders task lists as disabled checkboxes with a marker class', () => {
    const html = renderMarkdown('- [ ] open\n- [x] done');
    expect(html).toContain('<input type="checkbox" disabled=""');
    expect(html).toContain('<input type="checkbox" disabled="" checked=""');
    expect(html).toContain('task-list-item');
    expect(html).not.toContain('[ ] open');
  });

  it('does not treat inline brackets as tasks outside list items', () => {
    const html = renderMarkdown('A [x] in running text.');
    expect(html).toContain('[x]');
    expect(html).not.toContain('task-list-item');
  });

  it('renders code blocks without HTML processing', () => {
    const html = renderMarkdown('```\n<div>raw</div>\n```');
    expect(html).toContain('&lt;div&gt;');
  });
});
