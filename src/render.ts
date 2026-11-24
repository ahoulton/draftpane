import MarkdownIt, { type StateCore } from 'markdown-it';
import DOMPurify from 'dompurify';

const TASK_MARKER = /^\[([ xX])\](?=\s|$)\s?/;

/** GFM task lists: `- [ ] item` / `- [x] item` become disabled checkboxes. */
function taskLists(state: StateCore): void {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    const inline = tokens[i]!;
    const listItem = tokens[i - 2]!;
    if (inline.type !== 'inline' || tokens[i - 1]!.type !== 'paragraph_open' || listItem.type !== 'list_item_open') continue;
    const first = inline.children?.[0];
    const match = first?.type === 'text' ? TASK_MARKER.exec(first.content) : null;
    if (!first || !match) continue;
    first.content = first.content.slice(match[0].length);
    const checkbox = new state.Token('html_inline', '', 0);
    checkbox.content = `<input type="checkbox" disabled${match[1] === ' ' ? '' : ' checked'}> `;
    inline.children!.unshift(checkbox);
    listItem.attrJoin('class', 'task-list-item');
  }
}

const markdown = new MarkdownIt({ html: true, linkify: true, typographer: true });
markdown.core.ruler.push('task_lists', taskLists);

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  const href = node.tagName === 'A' ? node.getAttribute('href') : null;
  if (href && !href.startsWith('#')) {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

/** Markdown → sanitized HTML, safe to assign to innerHTML. */
export function renderMarkdown(source: string): string {
  return DOMPurify.sanitize(markdown.render(source));
}
