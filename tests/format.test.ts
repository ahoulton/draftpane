import { EditorSelection, EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { FORMAT_COMMANDS, runFormat, shortcutLabel, type FormatId } from '../src/format';

function setup(doc: string, anchor: number, head = anchor): EditorView {
  return new EditorView({ state: EditorState.create({ doc, selection: EditorSelection.single(anchor, head), extensions: [markdown({ base: markdownLanguage })] }) });
}
function apply(id: FormatId, doc: string, anchor: number, head = anchor): { text: string; from: number; to: number } {
  const view = setup(doc, anchor, head);
  runFormat(view, id);
  const { from, to } = view.state.selection.main;
  return { text: view.state.doc.toString(), from, to };
}

describe('inline formatting', () => {
  it('wraps and unwraps a selection', () => {
    const on = apply('bold', 'a word b', 2, 6);
    expect(on.text).toBe('a **word** b');
    const off = apply('bold', on.text, on.from, on.to);
    expect(off.text).toBe('a word b');
  });
  it('unwraps when markers sit outside the selection', () => {
    expect(apply('bold', 'a **word** b', 4, 8).text).toBe('a word b');
  });
  it('inserts a pair at an empty cursor with the cursor between', () => {
    const r = apply('underline', '', 0);
    expect(r.text).toBe('<u></u>');
    expect(r.from).toBe(3);
  });
  it('removes an empty pair around the cursor', () => {
    expect(apply('bold', '****', 2).text).toBe('');
  });
  it('does not wrap surrounding whitespace', () => {
    expect(apply('bold', 'a  word  b', 1, 9).text).toBe('a  **word**  b');
  });
  it('treats italic and bold independently', () => {
    expect(apply('italic', '**word**', 2, 6).text).toBe('***word***');
    expect(apply('bold', '*word*', 1, 5).text).toBe('***word***');
    expect(apply('italic', '***word***', 3, 7).text).toBe('**word**');
    expect(apply('bold', '***word***', 3, 7).text).toBe('*word*');
    expect(apply('italic', '**word**', 0, 8).text).toBe('***word***');
  });
  it('handles strikethrough, code and underline', () => {
    expect(apply('strikethrough', 'x', 0, 1).text).toBe('~~x~~');
    expect(apply('code', 'x', 0, 1).text).toBe('`x`');
    expect(apply('underline', 'x', 0, 1).text).toBe('<u>x</u>');
    expect(apply('underline', '<u>x</u>', 0, 8).text).toBe('x');
  });
  it('formats every selection range', () => {
    const view = new EditorView({
      state: EditorState.create({ doc: 'a b', selection: EditorSelection.create([EditorSelection.range(0, 1), EditorSelection.range(2, 3)]), extensions: [EditorState.allowMultipleSelections.of(true)] }),
    });
    runFormat(view, 'bold');
    expect(view.state.doc.toString()).toBe('**a** **b**');
  });
  it('does nothing when read-only', () => {
    const view = new EditorView({ state: EditorState.create({ doc: 'x', selection: EditorSelection.single(0, 1), extensions: [EditorState.readOnly.of(true)] }) });
    expect(runFormat(view, 'bold')).toBe(false);
    expect(view.state.doc.toString()).toBe('x');
  });
});

describe('links', () => {
  it('wraps text and parks the cursor in the url', () => {
    const r = apply('link', 'see site', 4, 8);
    expect(r.text).toBe('see [site]()');
    expect(r.from).toBe(11);
  });
  it('uses a selected url as the target', () => {
    const r = apply('link', 'https://a.dev', 0, 13);
    expect(r.text).toBe('[](https://a.dev)');
    expect(r.from).toBe(1);
  });
  it('unwraps an existing link', () => {
    expect(apply('link', '[site](https://a.dev)', 0, 21).text).toBe('site');
  });
});

describe('review fixes', () => {
  it('toggles a link off from the caret it leaves behind', () => {
    const on = apply('link', 'a label', 2, 7);
    expect(on.text).toBe('a [label]()');
    expect(apply('link', on.text, on.from).text).toBe('a label');
  });
  it('removes closing hashes with the heading', () => {
    expect(apply('heading2', '## Title ##', 3).text).toBe('Title');
    expect(apply('heading1', '## Title ##', 3).text).toBe('# Title');
  });
  it('uses a longer code delimiter around backticks', () => {
    const on = apply('code', 'a`b', 0, 3);
    expect(on.text).toBe('``a`b``');
    expect(apply('code', on.text, on.from, on.to).text).toBe('a`b');
  });
  it('pads code that starts or ends with a backtick and toggles it back', () => {
    const on = apply('code', '`x', 0, 2);
    expect(on.text).toBe('`` `x ``');
    expect(apply('code', on.text, on.from, on.to).text).toBe('`x');
  });
  it('removes a code span around the cursor or selection', () => {
    expect(apply('code', '`x`', 1, 2).text).toBe('x');
    expect(apply('code', '``', 1).text).toBe('');
  });
});

describe('review fixes, round two', () => {
  it('unwraps links whose destination has balanced parentheses', () => {
    const doc = '[site](https://example.com/a_(b))';
    expect(apply('link', doc, 0, doc.length).text).toBe('site');
  });
  it('does not unwrap when the cursor only touches the link', () => {
    expect(apply('link', '[a](u)', 0).text).toBe('[]()[a](u)');
    expect(apply('link', '[a](u)', 6).text).toBe('[a](u)[]()');
  });
  it('unwraps when only the label is selected', () => {
    expect(apply('link', '[site](https://a.dev)', 1, 5).text).toBe('site');
  });
  it('formats each paragraph of a multi-paragraph selection', () => {
    const doc = 'one\n\ntwo';
    const r = apply('bold', doc, 0, doc.length);
    expect(r.text).toBe('**one**\n\n**two**');
    expect(apply('bold', r.text, r.from, r.to).text).toBe(doc);
  });
  it('keeps trailing hashes on a plain line when adding a heading', () => {
    expect(apply('heading1', 'Title ##', 0).text).toBe('# Title ##');
    expect(apply('heading1', '# Title ##', 3).text).toBe('Title');
  });
});

describe('review fixes, round three', () => {
  it('formats blocks without a blank line separately and skips their prefixes', () => {
    const doc = '# Head\ntext\n- item';
    const r = apply('bold', doc, 0, doc.length);
    expect(r.text).toBe('# **Head**\n**text**\n- **item**');
    expect(apply('bold', r.text, r.from, r.to).text).toBe(doc);
  });
  it('leaves code blocks alone', () => {
    const doc = '```\n# c\n```';
    expect(apply('heading1', doc, 6).text).toBe(doc);
    expect(apply('bold', 'a\n```\nb\n```', 0, 11).text).toBe('**a**\n```\nb\n```');
  });
});

describe('review fixes, round four', () => {
  it('treats underscore emphasis as active', () => {
    expect(apply('italic', '_word_', 1, 5).text).toBe('word');
    expect(apply('bold', '__word__', 2, 6).text).toBe('word');
    expect(apply('italic', '_word_', 0, 6).text).toBe('word');
  });
  it('wraps destinations with unbalanced parentheses in angle brackets', () => {
    expect(apply('link', 'https://a.dev/x)', 0, 16).text).toBe('[](<https://a.dev/x)>)');
    expect(apply('link', 'https://a.dev', 0, 13).text).toBe('[](https://a.dev)');
  });
  it('converts and toggles setext headings without leaving the underline', () => {
    expect(apply('heading2', 'Title\n=====', 2).text).toBe('## Title');
    expect(apply('heading1', 'Title\n=====', 2).text).toBe('Title');
    expect(apply('heading2', 'Title\n-----', 2).text).toBe('Title');
    expect(apply('heading1', 'Title\n=====\nnext', 0, 11).text).toBe('Title\nnext');
  });
  it('still resolves links in a large document', () => {
    const doc = `${'filler line\n'.repeat(5000)}[site](https://a.dev)`;
    const start = doc.length - 21;
    expect(apply('link', doc, start + 3).text.endsWith('site')).toBe(true);
  });
});

describe('review fixes, round five', () => {
  it('toggles headings inside blockquotes and lists', () => {
    expect(apply('heading2', '> ## Title', 8).text).toBe('> Title');
    expect(apply('heading2', '> Title', 4).text).toBe('> ## Title');
    expect(apply('heading1', '- Item', 3).text).toBe('- # Item');
  });
  it('skips selections inside a single code line', () => {
    const doc = '```\nabc\n```';
    expect(apply('bold', doc, 4, 7).text).toBe(doc);
  });
  it('escapes unmatched brackets in link labels only', () => {
    expect(apply('link', 'a]b', 0, 3).text).toBe('[a\\]b]()');
    expect(apply('link', 'a[b]c', 0, 5).text).toBe('[a[b]c]()');
  });
  it('splits emphasis around a partial selection', () => {
    expect(apply('bold', '**word**', 3, 5).text).toBe('**w**or**d**');
    expect(apply('bold', '**word**', 2, 4).text).toBe('wo**rd**');
    expect(apply('italic', '_word_', 1, 3).text).toBe('wo_rd_');
    expect(apply('bold', '**word**', 4).text).toBe('word');
  });
});

describe('review fixes, round six', () => {
  it('ignores a cursor inside a code block', () => {
    const doc = '```\nabc\n```';
    expect(apply('bold', doc, 5).text).toBe(doc);
  });
  it('escapes brackets after astral characters', () => {
    expect(apply('link', '😀]', 0, 3).text).toBe('[😀\\]]()');
  });
  it('toggles emphasis across the line breaks of one paragraph', () => {
    const doc = 'first\nsecond';
    const on = apply('bold', doc, 0, doc.length);
    expect(on.text).toBe('**first\nsecond**');
    expect(apply('bold', on.text, on.from, on.to).text).toBe(doc);
    expect(apply('bold', on.text, 2, 14).text).toBe(doc);
  });
  it('leaves setext headings inside blockquotes alone', () => {
    const doc = '> Title\n> =====';
    expect(apply('heading2', doc, 3).text).toBe(doc);
  });
});

describe('line formatting', () => {
  it('toggles headings and replaces other levels', () => {
    expect(apply('heading2', 'Title', 0).text).toBe('## Title');
    expect(apply('heading2', '## Title', 3).text).toBe('Title');
    expect(apply('heading1', '### Title', 5).text).toBe('# Title');
  });
  it('numbers lists across lines, skipping blanks', () => {
    expect(apply('numberedList', 'a\n\nb\nc', 0, 6).text).toBe('1. a\n\n2. b\n3. c');
  });
  it('switches between list kinds and toggles off', () => {
    expect(apply('bulletList', '1. a', 0).text).toBe('- a');
    expect(apply('taskList', '- a', 0).text).toBe('- [ ] a');
    expect(apply('taskList', '- [ ] a', 0).text).toBe('a');
    expect(apply('bulletList', '- a', 0).text).toBe('a');
  });
  it('keeps indentation and composes quote with lists', () => {
    expect(apply('bulletList', '  a', 2).text).toBe('  - a');
    expect(apply('quote', '- a', 0).text).toBe('> - a');
    expect(apply('quote', '> - a', 0).text).toBe('- a');
  });
  it('ignores a line the selection only touches at its start', () => {
    expect(apply('quote', 'a\nb', 0, 2).text).toBe('> a\nb');
  });
});

describe('registry', () => {
  it('has unique ids and keys', () => {
    expect(new Set(FORMAT_COMMANDS.map((c) => c.id)).size).toBe(FORMAT_COMMANDS.length);
    expect(new Set(FORMAT_COMMANDS.map((c) => c.keys)).size).toBe(FORMAT_COMMANDS.length);
  });
  it('formats shortcut labels', () => {
    expect(shortcutLabel('Mod-Shift-x', false)).toBe('Ctrl+Shift+X');
    expect(shortcutLabel('Mod-Shift-x', true)).toBe('⌘⇧X');
    expect(shortcutLabel('Mod-`', false)).toBe('Ctrl+`');
  });
});
