// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderMarkdown } from '../src/render';

const katexImport = vi.hoisted(() => ({ count: 0 }));

vi.mock('katex', async (importOriginal) => {
  katexImport.count++;
  return importOriginal();
});

describe('renderMarkdown lazy KaTeX', () => {
  it('does not load KaTeX until a document contains math, and loads it once', async () => {
    await renderMarkdown('# Plain\n\nNo math here.');
    await renderMarkdown('Costs $5 and $10, code `$x$`.\n\n```\n$$x$$\n```');
    expect(katexImport.count).toBe(0);

    const [inline, display] = await Promise.all([
      renderMarkdown('Energy is $E = mc^2$.'),
      renderMarkdown('$$\n\\frac{a}{b}\n$$'),
    ]);
    expect(inline).toContain('class="katex"');
    expect(display).toContain('class="katex-display"');
    expect(await renderMarkdown('$F$\n: force')).toContain('class="katex"');
    expect(katexImport.count).toBe(1);
  });
});
