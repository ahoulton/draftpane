import { Compartment, EditorState, Prec, RangeSetBuilder, type Extension } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { formatKeymap } from './format';
import { DEFAULT_FIND_OPTIONS } from './find';
import { closeFind, findHasFocus, flushFind, findReplace, isFindOpen, openFind, restoreFind, stepFind, type FindMemory } from './find-panel';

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
  '.cm-md-math': { fontFamily: 'var(--font-mono)', fontSize: '0.9em', color: 'var(--accent)' },
});

const mathSyntaxMark = Decoration.mark({ class: 'cm-md-syntax' });
const mathBodyMark = Decoration.mark({ class: 'cm-md-math' });
const INLINE_MATH = /(^|[^\\])(\$)([^\n$]+?)\$(?!\d)/g;

function buildMathDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const ranges: { from: number; to: number; deco: Decoration }[] = [];

  for (const { from, to } of view.visibleRanges) {
    const startLine = view.state.doc.lineAt(from).number;
    const endLine = view.state.doc.lineAt(to).number;
    for (let n = startLine; n <= endLine; n++) {
      const line = view.state.doc.line(n);
      const text = line.text;
      if (n > 1 && /^:\s+/.test(text) && view.state.doc.line(n - 1).text.trim() !== '') {
        ranges.push({ from: line.from, to: line.from + 1, deco: mathSyntaxMark });
      }
      INLINE_MATH.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = INLINE_MATH.exec(text)) !== null) {
        const prefix = match[1]!;
        const dollarStart = line.from + match.index + prefix.length;
        const body = match[3]!;
        if (/^\s|\s$/.test(body) || body.startsWith('$')) continue;
        const bodyStart = dollarStart + 1;
        const bodyEnd = bodyStart + body.length;
        ranges.push({ from: dollarStart, to: bodyStart, deco: mathSyntaxMark });
        ranges.push({ from: bodyStart, to: bodyEnd, deco: mathBodyMark });
        ranges.push({ from: bodyEnd, to: bodyEnd + 1, deco: mathSyntaxMark });
      }
    }
  }

  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  for (const r of ranges) builder.add(r.from, r.to, r.deco);
  return builder.finish();
}

const mathLivePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildMathDecorations(view);
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildMathDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const styling = (raw: boolean): Extension => (raw ? [] : [syntaxHighlighting(livePreview), mathLivePreview]);
// Read-only content is not contenteditable; a tabindex keeps it focusable so selection,
// select-all and copy go through CodeMirror, which copies the full text rather than only
// the lines currently rendered.
const access = (readOnly: boolean): Extension =>
  readOnly
    ? [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: '0' })]
    : [];

/** One CodeMirror view serving Write (hybrid), Write + Raw and Read + Raw. */
export class MarkdownEditor {
  readonly view: EditorView;
  private readonly stylingSlot = new Compartment();
  private readonly accessSlot = new Compartment();
  private presentation: Presentation = { raw: false, readOnly: false };
  /** The find query and replace-row state carry over when another document is loaded. */
  private readonly findMemory: FindMemory = { options: DEFAULT_FIND_OPTIONS, replaceOpen: false };

  /** `findHost`, if given, is where the find panel floats (see `findReplace`). */
  constructor(
    parent: HTMLElement,
    private readonly onChange: () => void,
    private readonly findHost?: HTMLElement,
  ) {
    this.view = new EditorView({ parent, state: this.createState('') });
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  /**
   * Replaces the document with fresh undo history; does not count as an edit. A new
   * document starts scrolled to the top. `keepCursor` instead clamps the current selection
   * into the new text and keeps it in view (used when reloading from disk).
   */
  load(text: string, keepCursor = false): void {
    const head = keepCursor ? Math.min(this.view.state.selection.main.head, text.length) : 0;
    flushFind(this.view);
    const findOpen = isFindOpen(this.view.state);
    const findFocused = findHasFocus(this.view);
    this.view.setState(this.createState(text, head));
    // A new state starts with find closed; keep the panel (and its focus) across documents.
    if (findOpen) restoreFind(this.view, findFocused);
    this.view.dispatch({ effects: EditorView.scrollIntoView(head, { y: keepCursor ? 'center' : 'start' }) });
  }

  /** Selects the whole document and focuses it, in read-only presentations too. */
  selectAll(): void {
    this.view.focus();
    this.view.dispatch({ selection: { anchor: 0, head: this.view.state.doc.length } });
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

  /** Opens (or refocuses) the find panel; `replace` also shows the replace row. */
  openFind(replace = false): void {
    openFind(this.view, replace);
  }

  /** Moves to the next (1) or previous (-1) match, opening the panel if it is closed. */
  findStep(direction: 1 | -1): void {
    stepFind(this.view, direction);
  }

  closeFind(): void {
    closeFind(this.view);
  }

  isFindOpen(): boolean {
    return isFindOpen(this.view.state);
  }

  findHasFocus(): boolean {
    return findHasFocus(this.view);
  }

  /** Reopens the find panel with the remembered query (used when leaving the rendered preview). */
  reopenFind(focus: boolean): void {
    restoreFind(this.view, focus);
  }

  /** The find query and options, shared with the rendered preview's find. */
  get sharedFindMemory(): FindMemory {
    return this.findMemory;
  }

  private createState(doc: string, cursor = 0): EditorState {
    return EditorState.create({
      doc,
      selection: { anchor: cursor },
      extensions: [
        history(),
        // Highest precedence: the default keymap binds Mod-i (select parent) and Mod-u (undo selection).
        Prec.high(keymap.of(formatKeymap())),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown({ base: markdownLanguage, addKeymap: false }),
        findReplace(this.findMemory, this.findHost),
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
