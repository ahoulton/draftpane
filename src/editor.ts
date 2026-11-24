import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

export interface Presentation {
  /** Plain monospace source with no inline styling. */
  raw: boolean;
  readOnly: boolean;
}

/** Hybrid live preview: Markdown renders inline while its syntax characters stay visible, muted. */
const livePreview = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.8em', fontWeight: '700' },
  { tag: t.heading2, fontSize: '1.45em', fontWeight: '700' },
  { tag: t.heading3, fontSize: '1.2em', fontWeight: '650' },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: '650' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: 'var(--accent)' },
  { tag: t.url, color: 'var(--fg-muted)', textDecoration: 'underline' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)', fontSize: '0.88em' },
  { tag: t.quote, color: 'var(--fg-muted)', fontStyle: 'italic' },
  { tag: [t.processingInstruction, t.contentSeparator, t.labelName], color: 'var(--fg-muted)' },
  { tag: t.atom, color: 'var(--accent)' },
]);

const editorTheme = EditorView.theme({
  '&': { color: 'var(--fg)', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-sans)' },
  '.cm-content': { padding: '0', minHeight: '50vh', caretColor: 'var(--accent)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-placeholder': { color: 'var(--fg-muted)' },
});

const styling = (raw: boolean): Extension => (raw ? [] : syntaxHighlighting(livePreview));
const access = (readOnly: boolean): Extension =>
  readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [];

/** One CodeMirror view serving Write (hybrid), Write + Raw and Read + Raw. */
export class MarkdownEditor {
  readonly view: EditorView;
  private readonly stylingSlot = new Compartment();
  private readonly accessSlot = new Compartment();
  private presentation: Presentation = { raw: false, readOnly: false };

  constructor(
    parent: HTMLElement,
    private readonly onChange: () => void,
  ) {
    this.view = new EditorView({ parent, state: this.createState('') });
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  /**
   * Replaces the document with fresh undo history; does not count as an edit.
   * `keepCursor` clamps the current selection into the new text (used when reloading from disk).
   */
  load(text: string, keepCursor = false): void {
    const head = keepCursor ? Math.min(this.view.state.selection.main.head, text.length) : 0;
    this.view.setState(this.createState(text, head));
    if (keepCursor) this.view.dispatch({ effects: EditorView.scrollIntoView(head, { y: 'center' }) });
  }

  present(presentation: Presentation): void {
    this.presentation = presentation;
    this.view.dispatch({
      effects: [
        this.stylingSlot.reconfigure(styling(presentation.raw)),
        this.accessSlot.reconfigure(access(presentation.readOnly)),
      ],
    });
  }

  focus(): void {
    this.view.focus();
  }

  private createState(doc: string, cursor = 0): EditorState {
    return EditorState.create({
      doc,
      selection: { anchor: cursor },
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown({ base: markdownLanguage, addKeymap: false }),
        EditorView.lineWrapping,
        editorTheme,
        placeholder('Start writing…'),
        EditorView.contentAttributes.of({ 'aria-label': 'Markdown document', spellcheck: 'true' }),
        this.stylingSlot.of(styling(this.presentation.raw)),
        this.accessSlot.of(access(this.presentation.readOnly)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) this.onChange();
        }),
      ],
    });
  }
}
