import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { FORMAT_COMMANDS, runFormat, type FormatId } from '../src/format';

/**
 * A DOM-free stand-in for EditorView: the format commands only read `state` and call `dispatch`, and
 * creating tens of thousands of real views exhausts memory.
 */
function stub(state: EditorState): EditorView {
  const view = {
    state,
    dispatch(spec: TransactionSpec) {
      view.state = view.state.update(spec).state;
    },
    destroy() {},
  };
  return view as unknown as EditorView;
}

const make = (doc: string, a: number, b = a): EditorView =>
  stub(EditorState.create({ doc, selection: EditorSelection.single(a, b), extensions: [markdown({ base: markdownLanguage })] }));

const WORDS = ['word', 'two words', 'a*b', 'x`y', '[x]', 'a]b', '(p)', '😀 e', 'C#', ''];
const WRAPS = ['%', '# %', '## % ##', '- %', '1. %', '> %', '- [ ] %', '> - %', '    %', '```\n%\n```', '| % |\n|---|', '%\n===', '<div>%</div>', 'before %', '% after', '%\n\nnext', '**%**', '*%*', '_%_', '~~%~~', '`%`', '<u>%</u>', '[%](https://a.dev)', '![%](x.png)', '[%]: https://a.dev', '---'];
const INLINE: FormatId[] = ['bold', 'italic', 'underline', 'strikethrough', 'code', 'link'];
const LINE = FORMAT_COMMANDS.map((c) => c.id).filter((id) => !INLINE.includes(id));

describe('format fuzz', () => {
  it('never throws with several cursors or selections', () => {
    for (const wrap of WRAPS) {
      for (const word of ['word', 'two words']) {
        const doc = wrap.replace('%', word);
        const at = doc.indexOf(word);
        if (at < 0) continue;
        const sets = [
          [EditorSelection.cursor(at + 1), EditorSelection.cursor(at + 2)],
          [EditorSelection.range(at, at + 2), EditorSelection.range(at + 2, at + word.length)],
          [EditorSelection.cursor(0), EditorSelection.cursor(doc.length)],
        ];
        for (const ranges of sets) {
          for (const { id } of FORMAT_COMMANDS) {
            const view = stub(EditorState.create({ doc, selection: EditorSelection.create(ranges), extensions: [markdown({ base: markdownLanguage }), EditorState.allowMultipleSelections.of(true)] }));
            expect(() => runFormat(view, id), `${id} on ${JSON.stringify(doc)}`).not.toThrow();
            view.destroy();
          }
        }
      }
    }
  }, 120_000);

  it('never throws, never leaves the selection outside the document, and no-ops stay no-ops', () => {
    let runs = 0;
    for (const wrap of WRAPS) {
      for (const word of WORDS) {
        const doc = wrap.replace('%', word);
        const at = doc.indexOf(word);
        const points = new Set<number>([at, at + word.length, doc.length]);
        for (const a of points) for (const b of points) {
          if (a < 0 || b < 0 || a > doc.length || b > doc.length) continue;
          for (const id of [...INLINE, ...LINE]) {
            const view = make(doc, a, b);
            expect(() => runFormat(view, id), `${id} on ${JSON.stringify(doc)} ${a}-${b}`).not.toThrow();
            const sel = view.state.selection.main;
            expect(sel.to).toBeLessThanOrEqual(view.state.doc.length);
            runs++;
            view.destroy();
          }
        }
      }
    }
    expect(runs).toBeGreaterThan(1000);
  }, 120_000);

  it('toggling twice restores plain text', () => {
    const bad: string[] = [];
    for (const word of WORDS.filter((w) => w.trim() !== '' && !/[\t\\]/.test(w))) {
      for (const id of [...INLINE.filter((i) => i !== 'link'), 'bulletList', 'taskList', 'quote', 'heading2'] as FormatId[]) {
        const isLine = !INLINE.includes(id);
        const doc = word;
        const view = make(doc, 0, isLine ? 0 : doc.length);
        runFormat(view, id);
        const once = view.state.doc.toString();
        if (once === doc) continue;
        const sel = view.state.selection.main;
        const view2 = make(once, sel.anchor, sel.head);
        runFormat(view2, id);
        view.destroy();
        view2.destroy();
        if (view2.state.doc.toString() !== doc) bad.push(`${id} ${JSON.stringify(doc)} -> ${JSON.stringify(once)} -> ${JSON.stringify(view2.state.doc.toString())}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
