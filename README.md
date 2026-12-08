# DraftPane

A minimalist, client-side Markdown viewer and editor. No backend, no accounts, no telemetry — drafts live in your browser, disk files open straight from the File System Access API, and everything renders locally.

Live at [draftpane.houlton.dev](https://draftpane.houlton.dev).

## Features

- **Browser drafts** — a scratchpad that autosaves to `localStorage` (debounced 400 ms, plus <kbd>Ctrl/Cmd+S</kbd>), compressed so more writing fits in the browser's storage quota. Multiple drafts with a switcher in the File Details popover.
- **Disk files** — open `.md` files with the File System Access API, edit, and save straight back to disk (debounced 1000 ms). Content never touches `localStorage`. Reopens the last file on return (switchable in Settings, with a dismissible permission prompt); watches for external changes.
- **Folders** — open (or drop) a whole folder to browse and switch between its Markdown files from the File menu, and create new files in it. The listing is a collapsible tree like a file explorer: subfolders before files, folders collapsed except around the open file. The folder is remembered across sessions (Chromium browsers).
- **Write mode** — CodeMirror 6 with a hybrid live preview: Markdown syntax in your writing face, rendered-formatted emphasis for the rest.
- **Formatting toolbar** — in Write mode a toolbar above the editor runs the same actions as the shortcuts below (bold, italic, underline, strikethrough, code, link, headings, lists, quote). Hover a button to see its shortcut.
- **Formatting shortcuts** — in the editor, hold <kbd>Ctrl</kbd> (<kbd>Cmd</kbd> on macOS) and press: <kbd>B</kbd> bold, <kbd>I</kbd> italic, <kbd>U</kbd> underline (`<u>`, as Markdown has no underline), <kbd>K</kbd> link, <kbd>`</kbd> inline code, <kbd>Shift+X</kbd> strikethrough, <kbd>Alt+1</kbd> to <kbd>Alt+6</kbd> headings, <kbd>Shift+7</kbd> numbered list, <kbd>Shift+8</kbd> bulleted list, <kbd>Shift+9</kbd> task list, <kbd>Shift+.</kbd> quote. Each toggles, so pressing it again removes the formatting. Where a case isn't clearly supported (code blocks, tables, HTML, setext headings, selections spanning several blocks, a heading on a list item) the shortcut does nothing rather than risk breaking your Markdown.
- **Find and replace** — <kbd>Ctrl/Cmd+F</kbd> opens a small find panel floating in the top-right corner, in every mode (when it overlaps the text, the text makes room so it never hides a match) that highlights every match and counts them ("3 of 12"). <kbd>Enter</kbd> / <kbd>Shift+Enter</kbd>, <kbd>F3</kbd> / <kbd>Shift+F3</kbd> or <kbd>Ctrl/Cmd+G</kbd> / <kbd>Shift+Ctrl/Cmd+G</kbd> step through matches, toggles switch on match case, whole word and regular expressions, and <kbd>Esc</kbd> closes it. <kbd>Ctrl+H</kbd> (<kbd>Cmd+Option+F</kbd> on macOS) or the arrow on the left opens the replace row: <kbd>Enter</kbd> replaces the current match, **All** (<kbd>Ctrl/Cmd+Alt+Enter</kbd>) replaces every match in one step you can undo. In regex mode the replacement can use `$1`, `$<name>`, `$&` and `\n`. An invalid regex is flagged and searches nothing, and patterns that only match empty text (like `^`) match nothing. In the formatted Read view it searches the rendered page as it reads (find only, no replace): matches never run from one block into the next, and math and collapsed content are skipped. The query and options carry over when you switch modes.
- **Read mode** — full formatted preview (<kbd>Ctrl/Cmd+E</kbd> toggles) with responsive typography, plus a **Raw File** switch to see the plain Markdown source instead. A single newline renders as a line break, just as it looks in the editor. In every mode <kbd>Ctrl/Cmd+A</kbd> selects just the document text, never the surrounding app chrome.
- **LaTeX & variable definitions** — inline (`$...$`) and display (`$$...$$`) LaTeX math rendered locally via KaTeX (including document-scoped `\newcommand`/`\def` macros), plus concise definition lists (`Term` / `: definition`).
- **File menu** — open the popover from the down arrow beside the save status: rename, save to disk / change location, link status, browser drafts with inline storage management, import/export, and delete draft.
- **Stats** — live word count and reading time in the footer.
- **Themes & Settings** — system, light, and dark themes (with a pre-paint inline script so dark mode never flashes) in the bottom-right Settings menu, alongside default mode (`Auto` opens empty docs in Write and non-empty docs in Read), default view, reopen-last-file behaviour, and app installation.
- **System fonts** — native system sans, serif, and monospace stacks with zero external or bundled font downloads.
- **PWA & file handling** — installable via web app manifest and service worker, with OS file handling (`file_handlers` / `launchQueue`) to open `.md`, `.markdown`, and `.txt` files directly from the file manager.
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
| `draftpane:drafts` | Index: `{"activeId", "drafts":[{"id","name","updatedAt"}]}` |
| `draftpane:body:<id>` | One draft's body: raw-deflated and packed 15 bits per UTF-16 character (plain text when that is shorter); plain-text `draftpane:draft:<id>` keys from older versions are migrated on load |
| `draftpane:settings` | `{"theme","defaultMode","defaultView","reopenLastFile"}` |
| `draftpane:app_install` | `"installed"` or `"denied_by_user"` |
| `draftpane:reopen_dismissed` | `"1"` when the launch reopen prompt was dismissed |
| IDB `draftpane` store | Remembered disk-file and folder handles for session restore |

"Clear from Browser" removes every `draftpane:*` key and the IDB entries.
