// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderMarkdown } from '../src/render';

const katexImport = vi.hoisted(() => ({ fail: true }));

vi.mock('katex', async (importOriginal) => {
  if (katexImport.fail) throw new Error('chunk failed to load');
  return importOriginal();
});

describe('renderMarkdown without KaTeX', () => {
  it('shows math as escaped source when KaTeX cannot load, then retries on the next render', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = await renderMarkdown('Inline $a<b$ and\n\n$$\n\\frac{1}{2}\n$$');
    expect(failed).not.toContain('class="katex"');
    expect(failed).toContain('<code class="math-source">a&lt;b</code>');
    expect(failed).toContain('<pre><code class="math-source">\\frac{1}{2}</code></pre>');
    expect(errors).toHaveBeenCalledOnce();
    errors.mockRestore();

    katexImport.fail = false;
    expect(await renderMarkdown('$x^2$')).toContain('class="katex"');
  });
});
