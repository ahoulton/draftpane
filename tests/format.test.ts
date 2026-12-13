import { EditorSelection, EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { FORMAT_COMMANDS, ariaShortcut, formatKeymap, formatState, runFormat, shortcutLabel, type FormatId } from '../src/format';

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
      state: EditorState.create({ doc: 'a b', selection: EditorSelection.create([EditorSelection.range(0, 1), EditorSelection.range(2, 3)]), extensions: [markdown({ base: markdownLanguage }), EditorState.allowMultipleSelections.of(true)] }),
    });
    runFormat(view, 'bold');
    expect(view.state.doc.toString()).toBe('**a** **b**');
  });
  it('does nothing when read-only', () => {
    const view = new EditorView({ state: EditorState.create({ doc: 'x', selection: EditorSelection.single(0, 1), extensions: [markdown({ base: markdownLanguage }), EditorState.readOnly.of(true)] }) });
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
  it('does nothing for a selection across blocks', () => {
    const doc = 'one\n\ntwo';
    expect(apply('bold', doc, 0, doc.length).text).toBe(doc);
  });
  it('keeps trailing hashes on a plain line when adding a heading', () => {
    expect(apply('heading1', 'Title ##', 0).text).toBe('# Title ##');
    expect(apply('heading1', '# Title ##', 3).text).toBe('Title');
  });
});

describe('review fixes, round three', () => {
  it('does nothing for a selection across a heading and a paragraph', () => {
    const doc = '# Head\ntext\n- item';
    expect(apply('bold', doc, 0, doc.length).text).toBe(doc);
    expect(apply('bold', doc, 2, 6).text).toBe('# **Head**\ntext\n- item');
  });
  it('leaves code blocks alone', () => {
    const doc = '```\n# c\n```';
    expect(apply('heading1', doc, 6).text).toBe(doc);
    expect(apply('bold', 'a\n```\nb\n```', 0, 11).text).toBe('a\n```\nb\n```');
    expect(apply('bold', '```\nabc\n```', 4, 7).text).toBe('```\nabc\n```');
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
  it('leaves setext headings alone', () => {
    for (const id of ['heading1', 'heading2'] as const) {
      expect(apply(id, 'Title\n=====', 2).text).toBe('Title\n=====');
      expect(apply(id, 'Title\n-----', 2).text).toBe('Title\n-----');
    }
  });
  it('still resolves links in a large document', () => {
    const doc = `${'filler line\n'.repeat(5000)}[site](https://a.dev)`;
    const start = doc.length - 21;
    expect(apply('link', doc, start + 3).text.endsWith('site')).toBe(true);
  });
});

describe('review fixes, round five', () => {
  it('leaves headings inside blockquotes and lists alone', () => {
    for (const doc of ['> ## Title', '> Title', '- Item', '1. Item']) expect(apply('heading2', doc, 4).text).toBe(doc);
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

describe('review fixes, round seven', () => {
  it('does not format inside an inline code span', () => {
    expect(apply('bold', '`word`', 1, 5).text).toBe('`word`');
    expect(apply('italic', 'a `word` b', 5).text).toBe('a `word` b');
  });
  it('unwraps an inline code span from inside it', () => {
    expect(apply('code', '`word`', 3).text).toBe('word');
    expect(apply('code', 'a `word` b', 4, 6).text).toBe('a word b');
    expect(apply('code', '`` `x ``', 4).text).toBe('`x');
  });
  it('lets only one of several cursors edit a shared node', () => {
    const view = new EditorView({
      state: EditorState.create({
        doc: '**word**',
        selection: EditorSelection.create([EditorSelection.cursor(3), EditorSelection.cursor(5)]),
        extensions: [markdown({ base: markdownLanguage }), EditorState.allowMultipleSelections.of(true)],
      }),
    });
    expect(() => runFormat(view, 'bold')).not.toThrow();
    expect(view.state.doc.toString()).toBe('word');
  });
});

describe('review fixes, round eight', () => {
  it('starts a quote on a blank line', () => {
    expect(apply('quote', '', 0).text).toBe('> ');
    expect(apply('quote', 'a\n\nb', 2).text).toBe('a\n> \nb');
  });
  it('never inserts underline tags inside an HTML tag', () => {
    const doc = '<a href="x">link</a>';
    expect(apply('underline', doc, 3, 7).text).toBe(doc);
    expect(apply('underline', doc, 5).text).toBe(doc);
  });
  it('removes underline from a caret or selection inside the span', () => {
    expect(apply('underline', '<u>word</u>', 5).text).toBe('word');
    expect(apply('underline', 'a <u>word</u> b', 5, 8).text).toBe('a word b');
    expect(apply('underline', '<U>word</U>', 6).text).toBe('word');
  });
});

describe('audit: literal text and blocks', () => {
  it('keeps a quote spanning blank lines as one quote', () => {
    const doc = 'a\n\nb';
    const on = apply('quote', doc, 0, doc.length);
    expect(on.text).toBe('> a\n>\n> b');
    expect(apply('quote', on.text, 0, on.text.length).text).toBe(doc);
  });
  it('never edits literal text in code blocks or code spans', () => {
    for (const doc of ['```\n`x`\n```', '```\n****\n```', '```\n<u></u>\n```', '    `x`']) {
      for (const id of ['bold', 'italic', 'underline', 'strikethrough', 'code', 'link'] as const) {
        const caret = doc.indexOf('x') > 0 ? doc.indexOf('x') : doc.indexOf('**') + 2 || 6;
        expect(apply(id, doc, Math.min(caret, doc.length)).text).toBe(doc);
      }
    }
  });
  it('removes an empty backtick pair around a cursor', () => {
    expect(apply('code', 'a `` b', 3).text).toBe('a  b');
  });
});

describe('audit: delimiters at the selection edge', () => {
  it('leaves code alone next to an unmatched backtick', () => {
    expect(apply('code', 'a x` b', 2, 3).text).toBe('a x` b');
    expect(apply('code', 'a `x b', 3, 4).text).toBe('a `x b');
  });
  it('leaves a link label ending in a backslash alone', () => {
    expect(apply('link', 'a\\', 0, 2).text).toBe('a\\');
    expect(apply('link', 'a\\\\b', 0, 4).text).toBe('[a\\\\b]()');
  });
  it('unwraps underline from inside the span', () => {
    expect(apply('underline', '<u>word</u>', 5).text).toBe('word');
    expect(apply('underline', '<u>word</u>', 4, 6).text).toBe('word');
  });
});

describe('audit: empty headings', () => {
  it('toggles an empty ATX heading', () => {
    expect(apply('heading2', '##', 1).text).toBe('');
    expect(apply('heading1', '##', 1).text).toBe('# ');
    expect(apply('heading1', '# #', 1).text).toBe('');
    expect(apply('heading1', '#tag', 1).text).toBe('# #tag');
    expect(apply('heading1', '# C#', 3).text).toBe('C#');
  });
});

describe('audit: markers and offsets', () => {
  it('only ignores asterisks the parser reports as markers', () => {
    expect(apply('bold', '*foo', 0, 4).text).toBe('*foo');
    expect(apply('bold', 'foo*', 0, 4).text).toBe('foo*');
    expect(apply('italic', '**word**', 0, 8).text).toBe('***word***');
    expect(apply('strikethrough', '~5 items', 0, 8).text).toBe('~5 items');
  });
  it('keeps tag offsets correct next to characters whose case mapping changes length', () => {
    const doc = 'İ <u>word</u> İ';
    expect(apply('underline', doc, 7).text).toBe('İ word İ');
    expect(apply('underline', '<U>x</U> İ', 4).text).toBe('x İ');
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

describe('keyboard shortcuts', () => {
  function press(keys: string, doc: string, anchor: number, head = anchor): { text: string; announced: string[] } {
    const announced: string[] = [];
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.single(anchor, head),
        extensions: [
          markdown({ base: markdownLanguage }),
          EditorView.updateListener.of((update) => {
            for (const tr of update.transactions) for (const e of tr.effects) if (e.is(EditorView.announce)) announced.push(e.value);
          }),
        ],
      }),
    });
    const binding = formatKeymap().find((b) => b.key === keys)!;
    expect(binding.run!(view)).toBe(true);
    return { text: view.state.doc.toString(), announced };
  }

  it('announces a shortcut that cannot apply instead of failing silently', () => {
    expect(press('Mod-b', '```\ncode\n```', 5, 7)).toEqual({ text: '```\ncode\n```', announced: ['Bold isn’t available here'] });
    expect(press('Mod-Alt-1', '| a |\n| - |\n| 1 |', 2)).toEqual({ text: '| a |\n| - |\n| 1 |', announced: ['Heading 1 isn’t available here'] });
  });

  it('stays quiet when the shortcut formats', () => {
    expect(press('Mod-b', 'a word', 2, 6)).toEqual({ text: 'a **word**', announced: [] });
  });
});

describe('formatState', () => {
  const at = (id: FormatId, doc: string, anchor: number, head = anchor) => formatState(setup(doc, anchor, head).state, id);

  it('is active only where the command would remove the format', () => {
    expect(at('bold', 'a **word** b', 6)).toEqual({ available: true, active: true });
    expect(at('bold', 'a word b', 4)).toEqual({ available: true, active: false });
    expect(at('link', '[label](https://x.y)', 3)).toEqual({ available: true, active: true });
  });

  it('treats another heading level or list type as inactive', () => {
    expect(at('heading2', '## Title', 4).active).toBe(true);
    expect(at('heading1', '## Title', 4).active).toBe(false);
    expect(at('bulletList', '1. item', 4).active).toBe(false);
  });

  it('is unavailable where the command is a no-op or the editor is read-only', () => {
    expect(at('bold', '```\ncode\n```', 6).available).toBe(false);
    const readOnly = EditorState.create({ doc: 'word', extensions: [markdown({ base: markdownLanguage }), EditorState.readOnly.of(true)] });
    expect(formatState(readOnly, 'bold').available).toBe(false);
  });

  it('labels shortcuts for aria-keyshortcuts', () => {
    expect(ariaShortcut('Mod-Shift-x', false)).toBe('Control+Shift+X');
    expect(ariaShortcut('Mod-Alt-1', true)).toBe('Meta+Alt+1');
  });
});
