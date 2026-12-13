import { EditorSelection, EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { continueList, indentListItem, outdentListItem, pasteLink } from '../src/format';

/** `|` marks the cursor; `«` and `»` a selection. */
function setup(marked: string, readOnly = false): EditorView {
  const doc = marked.replace(/[|«»]/g, '');
  const cursor = marked.indexOf('|');
  const selection = cursor >= 0 ? EditorSelection.single(cursor) : EditorSelection.single(marked.indexOf('«'), marked.indexOf('»') - 1);
  return new EditorView({
    state: EditorState.create({ doc, selection, extensions: [markdown({ base: markdownLanguage }), EditorState.readOnly.of(readOnly)] }),
  });
}

/** The document with `|` at the cursor, or null when the command declined. */
function run(command: (view: EditorView) => boolean, marked: string): string | null {
  const view = setup(marked);
  if (!command(view)) return null;
  const text = view.state.doc.toString();
  const head = view.state.selection.main.head;
  return `${text.slice(0, head)}|${text.slice(head)}`;
}

describe('continueList (Enter)', () => {
  it('starts the next bullet, numbered or task item at the end of a tight item', () => {
    expect(run(continueList, '- one|')).toBe('- one\n- |');
    expect(run(continueList, '* a\n* two|')).toBe('* a\n* two\n* |');
    expect(run(continueList, '1. one\n2. two|')).toBe('1. one\n2. two\n3. |');
    expect(run(continueList, '9) nine|')).toBe('9) nine\n10) |');
    expect(run(continueList, '- [x] done|')).toBe('- [x] done\n- [ ] |');
    expect(run(continueList, '- a\n  - nested|')).toBe('- a\n  - nested\n  - |');
  });

  it('keeps the spacing after the marker', () => {
    expect(run(continueList, '1.  wide|')).toBe('1.  wide\n2.  |');
  });

  it('leaves the list on an empty item', () => {
    expect(run(continueList, '- one\n- |')).toBe('- one\n|');
    expect(run(continueList, '- one\n- [ ] |')).toBe('- one\n|');
    expect(run(continueList, '1. one\n2.|')).toBe('1. one\n|');
  });

  it('falls through everywhere else', () => {
    expect(run(continueList, '- one|\n- two')).not.toBeNull();
    expect(run(continueList, '- o|ne')).toBeNull();
    expect(run(continueList, 'plain|')).toBeNull();
    expect(run(continueList, '- one\n\n- two|')).toBeNull();
    expect(run(continueList, '- one|\n  lazy')).toBeNull();
    expect(run(continueList, '```\n- code|\n```')).toBeNull();
    expect(run(continueList, '- - -|')).toBeNull();
    expect(run(continueList, 'para\n2. not a list|')).toBeNull();
  });

  it('does nothing in a read-only document', () => {
    expect(continueList(setup('- one|', true))).toBe(false);
  });
});

describe('indentListItem / outdentListItem (Tab, Shift-Tab)', () => {
  it('nests an item under the one above by that item’s marker width', () => {
    expect(run(indentListItem, '- a\n- b|')).toBe('- a\n  - b|');
    expect(run(indentListItem, '1. a\n2. b|')).toBe('1. a\n   2. b|');
  });

  it('moves a nested item back to its parent’s level', () => {
    expect(run(outdentListItem, '- a\n  - b|')).toBe('- a\n- b|');
    expect(run(outdentListItem, '1. a\n   - b\n     - c|')).toBe('1. a\n   - b\n   - c|');
  });

  it('declines outside list items so Tab still moves focus', () => {
    expect(run(indentListItem, 'plain|')).toBeNull();
    expect(run(outdentListItem, '- top|')).toBeNull();
    expect(run(indentListItem, '```\n- code|\n```')).toBeNull();
  });

  it('indents every selected item, and declines when a selected line is not an item', () => {
    const view = setup('- a\n- «b\n- c»');
    expect(indentListItem(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('- a\n  - b\n  - c');
    expect(indentListItem(setup('- a\n«para»'))).toBe(false);
  });
});

describe('pasteLink', () => {
  const paste = (marked: string, text: string): string | null => {
    const view = setup(marked);
    return pasteLink(view, text) ? view.state.doc.toString() : null;
  };

  it('links selected text to a pasted URL', () => {
    expect(paste('see «the docs» now', 'https://example.com/a')).toBe('see [the docs](https://example.com/a) now');
    expect(paste('«x [y»', ' https://e.com/(1) ')).toBe('[x \\[y](<https://e.com/(1)>)');
  });

  it('leaves other pastes alone', () => {
    expect(paste('see «the docs» now', 'not a url')).toBeNull();
    expect(paste('see |the docs', 'https://example.com')).toBeNull();
    expect(paste('«https://a.com»', 'https://b.com')).toBeNull();
    expect(paste('`«code»`', 'https://b.com')).toBeNull();
    expect(paste('[«label»](https://a.com)', 'https://b.com')).toBeNull();
  });
});
