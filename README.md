# DraftPane

A minimalist, client-side Markdown viewer and editor. No backend, no accounts, no telemetry — drafts live in your browser, disk files open straight from the File System Access API, and everything renders locally.

Live at [draftpane.houlton.dev](https://draftpane.houlton.dev).

## Features

- **Browser drafts** — a scratchpad that autosaves to `localStorage` (debounced 400 ms, plus <kbd>Ctrl/Cmd+S</kbd>), compressed so more writing fits in the browser's storage quota. Multiple drafts with a switcher in the File menu. An untitled draft takes its name from its first `# Heading` until you rename it, empty untitled drafts are cleaned up when you leave them, and deleting a draft is instant with an **Undo** toast.
- **Disk files** — open `.md` files with the File System Access API, edit, and save straight back to disk (debounced 1000 ms). Content never touches `localStorage`. Reopens the last file on return (switchable in Settings, with a dismissible permission prompt); watches for external changes.
- **Folders** — open (or drop) a whole folder to browse and switch between its Markdown files from the File menu, and create new files in it. The listing is a collapsible tree like a file explorer: subfolders before files, folders collapsed except around the open file. The folder is remembered across sessions (Chromium browsers).
- **Write mode** — CodeMirror 6 with a hybrid live preview: Markdown syntax in your writing face, rendered-formatted emphasis for the rest. Wrapped list and quote lines hang under their text, and you can scroll past the end.
- **Smart lists** (on by default, switchable in Settings) — <kbd>Enter</kbd> at the end of a list item starts the next one (numbers count up, tasks start unticked), <kbd>Enter</kbd> on an empty item ends the list, <kbd>Shift+Enter</kbd> is a plain line break, and <kbd>Tab</kbd> / <kbd>Shift+Tab</kbd> nest list items (elsewhere Tab still moves focus). Pasting a URL over selected text makes a link.
- **Formatting toolbar** — in Write mode a toolbar runs the same actions as the shortcuts below (bold, italic, underline, strikethrough, code, link, a Heading menu for paragraph and H1–H6, lists, quote). Buttons show when a format is already applied at the cursor and dim where it can't apply; hover one to see its shortcut. On wide screens it sits in the top bar; on touch screens it sits above the keyboard.
- **Formatting shortcuts** — in the editor, hold <kbd>Ctrl</kbd> (<kbd>Cmd</kbd> on macOS) and press: <kbd>B</kbd> bold, <kbd>I</kbd> italic, <kbd>U</kbd> underline (`<u>`, as Markdown has no underline), <kbd>K</kbd> link, <kbd>`</kbd> inline code, <kbd>Shift+X</kbd> strikethrough, <kbd>Alt+1</kbd> to <kbd>Alt+6</kbd> headings, <kbd>Shift+7</kbd> numbered list, <kbd>Shift+8</kbd> bulleted list, <kbd>Shift+9</kbd> task list, <kbd>Shift+.</kbd> quote. Each toggles, so pressing it again removes the formatting. Where a case isn't clearly supported (code blocks, tables, HTML, setext headings, selections spanning several blocks, a heading on a list item) the shortcut does nothing rather than risk breaking your Markdown, and screen readers hear why.
- **Find and replace** — <kbd>Ctrl/Cmd+F</kbd> opens a small find panel floating in the top-right corner, in every mode (when it overlaps the text, the text makes room so it never hides a match) that highlights every match and counts them ("3 of 12"). <kbd>Enter</kbd> / <kbd>Shift+Enter</kbd>, <kbd>F3</kbd> / <kbd>Shift+F3</kbd> or <kbd>Ctrl/Cmd+G</kbd> / <kbd>Shift+Ctrl/Cmd+G</kbd> step through matches, toggles (<kbd>Alt+C</kbd>, <kbd>Alt+W</kbd>, <kbd>Alt+R</kbd>) switch on match case, whole word and regular expressions, and <kbd>Esc</kbd> closes it. <kbd>Ctrl+H</kbd> (<kbd>Cmd+Option+F</kbd> on macOS) or the arrow on the left opens the replace row: <kbd>Enter</kbd> replaces the current match, **All** (<kbd>Ctrl/Cmd+Alt+Enter</kbd>) replaces every match in one step you can undo. In regex mode the replacement can use `$1`, `$<name>`, `$&` and `\n`. An invalid regex is flagged and searches nothing, and patterns that only match empty text (like `^`) match nothing. In the formatted Read view it searches the rendered page as it reads (find only, no replace): matches never run from one block into the next, and math and collapsed content are skipped. The query and options carry over when you switch modes, and matches stay visible in Windows High Contrast.
- **Read mode** — the mode toggle in the top bar shows **Write** or **Read** (<kbd>Ctrl/Cmd+E</kbd> switches) between editing and a full formatted preview with responsive typography; the view toggle beside it shows **Formatted** or **Raw** (<kbd>Ctrl/Cmd+Shift+E</kbd>), where Raw is the plain Markdown source. Switching keeps the same text at the top of the screen. Task-list checkboxes can be ticked right in the preview (the source updates and autosaves), and `#heading` links jump within the document. A single newline renders as a line break, just as it looks in the editor. In every mode <kbd>Ctrl/Cmd+A</kbd> selects just the document text, never the surrounding app chrome.
- **LaTeX & variable definitions** — inline (`$...$`) and display (`$$...$$`) LaTeX math rendered locally via KaTeX (including document-scoped `\newcommand`/`\def` macros), plus concise definition lists (`Term` / `: definition`).
- **File menu** — open it by clicking the file name in the top bar (<kbd>Ctrl/Cmd+Shift+O</kbd>): rename, Move to Disk / Save As (<kbd>Ctrl/Cmd+Shift+S</kbd>), Open File (<kbd>Ctrl/Cmd+O</kbd>), Save a Copy, browser drafts with inline storage management, and New Draft (<kbd>Alt+Shift+N</kbd>). A filter appears once there are more than eight drafts and files; <kbd>↑</kbd>/<kbd>↓</kbd> move through the lists, <kbd>→</kbd>/<kbd>←</kbd> open and close folders, <kbd>Delete</kbd> deletes a draft and <kbd>F2</kbd> renames it. A failed save or a file that needs permission to reopen gets a Retry / Reopen row here. If a file changes on disk while you have edits, you can reload, keep your version, or **Keep Both** (your text is saved as a new draft). Dropping several Markdown files imports them all as drafts.
- **Save status** — the dot and label beside the file menu show Saved, Edited (autosave pending), Saving and errors (with a Retry toast); <kbd>Ctrl/Cmd+S</kbd> briefly confirms "Saved ✓", hovering shows when it last saved, and the tab title starts with "•" while there are unsaved changes.
- **Stats** — word count ("1,234 words · 7 min read", or the selection's count while text is selected) in the footer.
- **Themes & Settings** — system, light, and dark themes (with a pre-paint inline script so dark mode never flashes; the browser's title bar follows a manually chosen theme), picked with the theme button beside the bottom-right Settings menu: it shows the current theme and cycles System → Light → Dark. The Settings menu holds default mode (`Auto` opens empty docs in Write and non-empty docs in Read; a mode or view you pick carries across documents for the session), default view, reopen-last-file behaviour, smart lists, a full keyboard shortcut list, and app installation.
- **Printing** — <kbd>Ctrl/Cmd+P</kbd> prints the rendered document from any mode, without the app's controls, in light colours, with link URLs shown.
- **Touch & mobile** — 44 px touch targets, 16 px text fields (no iOS zoom), a layout that shrinks above the on-screen keyboard and stays clear of notches.
- **System fonts** — native system sans, serif, and monospace stacks with zero external or bundled font downloads.
- **PWA & file handling** — installable via web app manifest (with a maskable icon) and service worker, with OS file handling (`file_handlers` / `launchQueue`) to open `.md`, `.markdown`, and `.txt` files directly from the file manager. After a new version is deployed, open windows offer a **Reload** toast instead of switching silently.
- **Sanitized HTML** — markdown-it output runs through DOMPurify; external links get `rel="noopener noreferrer"`.

## Development

```bash
npm install
npm run dev        # Vite dev server
npm test           # Vitest (storage, stats, render)
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + production build to dist/
npm run preview    # serve dist/ locally
```

Requires Node 22+ (see `.node-version`).

## Deploying (Cloudflare Pages)

The repo contains a `wrangler.jsonc` (static-assets Worker config, output `dist/`), so a
push to `main` deploys automatically once the Pages project is connected:

- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Node version:** 22 (detected via `.node-version`)

Manual deploy from a machine with Cloudflare credentials:

```bash
npm run deploy   # build + wrangler deploy
```

## Storage keys

All `localStorage` keys are namespaced `draftpane:*`:

| Key | Contents |
| --- | --- |
| `draftpane:drafts` | Index: `{"activeId", "drafts":[{"id","name","updatedAt","userNamed"}]}` |
| `draftpane:body:<id>` | One draft's body: raw-deflated and packed 15 bits per UTF-16 character (plain text when that is shorter); plain-text `draftpane:draft:<id>` keys from older versions are migrated on load |
| `draftpane:settings` | `{"theme","defaultMode","defaultView","reopenLastFile","smartLists"}` |
| `draftpane:app_install` | `"installed"` or `"denied_by_user"` |
| `draftpane:reopen_dismissed` | `"1"` when the launch reopen prompt was dismissed |
| `draftpane:offline_ready` | `"1"` once the "Ready to work offline" toast has been shown |
| IDB `draftpane` store | Remembered disk-file and folder handles for session restore |

"Clear Browser Data…" removes every `draftpane:*` key and the IDB entries.
