# Repository Guidelines

## Project Overview
Minimalist, zero-backend, client-side Markdown viewer and editor (`draftpane`). Designed for distraction-free writing, speed, and privacy. Runs entirely in the browser with no telemetry, accounts, or remote storage. Supports local browser scratchpad drafts (persisted in `localStorage`) and direct disk file editing via the Chromium File System Access API (persisting file handles across reloads via IndexedDB).

## Architecture & Data Flow
Zero-framework vanilla TypeScript application built around CodeMirror 6 and `markdown-it`. Orchestrated by `src/main.ts`.

- **Document Model**: Modeled as a tagged union `type Doc = DraftDoc | FileDoc` (`src/main.ts`):
  - `DraftDoc` (`kind: 'draft'`): Multi-draft scratchpad stored in `localStorage` by ID (`draftpane:body:<id>`, compressed via `encodeDraft()` in `src/draft-codec.ts`) and indexed by `draftpane:drafts`.
  - `FileDoc` (`kind: 'file'`): Direct disk file bound to a `FileSystemFileHandle`. Tracks `savedText` and `lastModified` for dirty checking. Content never touches `localStorage`.
- **Draft list**: The file popover's Browser Drafts list (`refreshPopover()` in `src/main.ts`) gives each draft row (`menuItem()` with a `remove` callback) its own delete button (`.draft-delete`, beside the row button, not inside it). It and "Delete Current Draft" both call `deleteDraft(id)`, which confirms first and re-checks `DraftStore.has(id)` afterwards; only deleting the open draft moves the editor on (`DraftStore.remove()` picks the most recent remaining draft, or creates a fresh one if it was the last). Deleting any other draft leaves the open document, and its pending autosave, alone.
- **Loading overlay**: Document loads that can be slow (`openHandle()` for disk files, `importAsDraft()` for dropped or picked files) bump `openGeneration` and call `loading.begin()` (`LoadingIndicator` in `src/loading.ts`). Only if the load is still running after `LOADING_DELAY_MS` (1 s) does `#loading-overlay` cover the canvas; while shown, the editor, preview, find dock and format toolbar are `inert`, `#canvas` has `aria-busy`, and the `#loading-status` live region says so. Only the latest load counts: a newer load or `supersedeLoads()` (called by `switchDraft()`, `newDraft()` and `closeFile()`, so picking a draft also escapes a stuck load) makes an older load's `done` a no-op and its result is dropped. Every exit, including read failures (which now show a toast), ends the load in a `finally`. Draft switches are synchronous and never show it; silent external reloads (`checkExternal()`) do not use it. Under `prefers-reduced-motion` the spinner and fade are dropped.
- **Folders**: An opened folder (`folder: OpenFolder | null` in `src/main.ts`) is a listing in the file popover, not a document. `listMarkdownFiles()` (`src/files.ts`) walks it breadth-first (skipping hidden entries and `node_modules`, capped at `MAX_FOLDER_FILES`) and returns files in `compareTreePaths()` order (`src/folder-tree.ts`: in every folder, subfolders first, then files). `folderRows()` turns that into visible rows given `OpenFolder.expanded`; folders start collapsed, and `scanFolder()` expands the ancestors (`ancestorFolders()`) of a newly opened file. `renderFolder()` draws headings as toggle buttons (`aria-expanded`). The listing is re-run each time the popover refreshes; choosing a file opens it as a `FileDoc` via `openHandle()`.
- **Editing & Autosave Pipeline**:
  - User typing triggers CodeMirror `EditorView.updateListener`, firing `onDocChange()` (`src/main.ts`).
  - **Browser Drafts**: Debounced autosave (400 ms, `DRAFT_AUTOSAVE_MS`) persists text via `DraftStore.write()` (`src/storage.ts`).
  - **Disk Files**: Dirty check evaluates `editor.text !== doc.savedText`. Debounced autosave (1000 ms, `DISK_AUTOSAVE_MS`) queues a write to `writeText(target.handle, text)` (`src/files.ts`). Writes are serialized via a promise mutex chain (`diskWrite = diskWrite.then(...)`).
  - `diskWritePending` flag prevents DraftPane's own disk writes from triggering external modification detectors.
  - **Stats**: Debounced metrics update (150 ms, `STATS_DEBOUNCE_MS`) recalculates word count and reading time (`src/stats.ts`).
- **View & Mode Pipeline**:
  - Two modes: **Write** (default) and **Read** (`src/main.ts`).
  - Two views: **Formatted** (hybrid live-preview or rendered HTML) and **Raw** (monospaced plain Markdown).
  - **Write Mode**: CodeMirror manages editing with hybrid inline styling via `@lezer/highlight` tags (`src/editor.ts`). In Raw view, hybrid styling is swapped via a CodeMirror `Compartment`.
  - **Read Mode**: CodeMirror host (`#editor`) is hidden; `#preview` is displayed. `renderMarkdown()` (`src/render.ts`) parses with `markdown-it` (`breaks: true`, so single newlines render as `<br>` instead of collapsing into spaces), converts GFM task lists to disabled checkboxes, shows tag-like text with no later closing tag (e.g. a stray `<one>`) as literal text in the `unclosed_tags` core rule (`unclosedTagsAsText()`, which runs after the inline rule and pairs each closing tag with the nearest open tag of that name among the `html_block`/`html_inline` tokens markdown-it itself parsed, so code, fences, comments and escapes never count; an unclosed `html_inline` becomes text, and an `html_block` opening with an unclosed tag is re-parsed with the block parser, and tags in raw-text elements and comments are ignored; void and `/>` tags still count as HTML), sanitizes via `DOMPurify`, and adds `rel="noopener noreferrer"` to external links. `renderMarkdown()` is async: KaTeX is dynamically imported (its own chunk) only when the parsed tokens contain math, and if it fails to load the math is shown as escaped source. `refreshPreview()` uses a generation counter so only the latest render writes to `#preview`. `src/sw.js` precaches lazily imported chunks it finds in the entry script so math still works offline.
- **External File Synchronization**:
  - Observes external edits on disk files via `FileSystemObserver` (with fallback to `file.lastModified` on `window` `focus` and `visibilitychange`).
  - If external modifications occur and editor is clean: reloads silently without losing cursor position.
  - If editor is dirty: prompts via `confirmDialog` ("Reload from disk or keep current draft?").

## Key Directories
- `src/`: Core application source files, styles, and typings.
  - `src/main.ts`: Application orchestrator, document lifecycle, state machine, and UI event binding.
  - `src/editor.ts`: CodeMirror 6 setup, keymaps (`addKeymap: false` on markdown to prevent auto-continuing lists), and compartment reconfiguration.
  - `src/format.ts`: Shared formatting commands (`FORMAT_COMMANDS`, `runFormat`, `formatKeymap`, `shortcutLabel`); keyboard shortcuts and toolbar UI both call these. Underline is `<u>`.
  - `src/find.ts`: Find and replace logic with no DOM: `buildQuery` (wraps `@codemirror/search`'s `SearchQuery`: plain queries literal, zero-length regex matches rejected), `MatchList` (lazy, cached per document via `matchesFor`, counted up to `COUNT_LIMIT`), `stepMatch` / `nearestMatch` navigation, `expandReplacement` (`$1`, `$<name>`, `$&`, `$0`, `$$`, `\n`, `\t`), `replaceOne` and `replaceAll` (one transaction, no-ops skipped, nothing on read-only).
  - `src/find-panel.ts`: The find panel as a CodeMirror extension (`findReplace(memory)`): state field shown via `showPanel`, match highlighter (rescans after edits once typing pauses, `FIND_REFRESH_MS`), the `FindPanel` DOM (placed in `#find-host`, floating top right of the canvas via `panels({ topContainer })`; while it covers the text column `panelOverlap()` reserves its height as `--find-overlap` content padding and a scroll margin), `openFind` / `stepFind` / `closeFind` / `restoreFind`, and `findShortcut` (global shortcuts bound in `main.ts`; in the formatted Read view they go to `PreviewFind`). Large documents (`LARGE_DOC`) apply typed queries after a pause.
  - `src/find-ui.ts`: Find panel DOM shared by both finds (`createFindPanelDom`, `renderOptions`, `renderCount`) and `panelOverlap`.
  - `src/preview-find.ts`: Find (no replace) in the rendered preview. `indexPreview` flattens the visible text (whitespace collapsed outside `<pre>`, hidden content left out; every text boundary, meaning block edges, each `<br>`, and shown-but-unsearched content like KaTeX output (marked by `math-mark.ts`, not by class) or images, becomes an inserted break; a closed `<details>` contributes only its summary that `acceptFor` never lets a match cross) with per-character DOM positions; matching reuses `find.ts` on that text, `rangeFor` maps matches to DOM ranges, shown with the CSS Custom Highlight API. `PreviewFind` re-indexes on preview mutations, reserves `--find-overlap` padding on `#preview`, and shares `FindMemory` with the editor (`MarkdownEditor.sharedFindMemory`); `applyMode()` moves an open panel between editor and preview.
  - `src/render.ts`: Markdown parsing (`markdown-it`), task list transform, and `DOMPurify` HTML sanitization.
  - `src/storage.ts`: `DraftStore` (localStorage CRUD, index corruption recovery, legacy plain-text body migration, quota tracking), settings serializer.
  - `src/draft-codec.ts`: Draft body encoding (`encodeDraft` / `decodeDraft`): raw deflate (`fflate`, synchronous so unload flushes still work) packed 15 bits per UTF-16 code unit, falling back to raw text when that is not shorter.
  - `src/files.ts`: File System Access API wrappers, permission handling, folder listing, fallback file picker/downloader, and IndexedDB session handle persistence.
  - `src/folder-tree.ts`: Folder listing layout: `compareTreePaths` (folders-first order), `ancestorFolders`, and `folderRows` (visible rows for the expanded folders).
  - `src/loading.ts`: `LoadingIndicator` (delayed show, latest-load-wins `begin()` / `cancel()`) and `LOADING_DELAY_MS`.
  - `src/ui.ts`: DOM query helper (`byId`), `<dialog>` modal wrapper (`confirmDialog`), toasts (`notify`), time/byte formatters.
  - `src/stats.ts`: Text metrics (`countWords`, `readingMinutes`).
  - `src/debounce.ts`: Debounce scheduler interface (`schedule`, `flush`, `cancel`).
  - `src/fs-access.d.ts`: Ambient typings for File System Access API and `FileSystemObserver`.
  - `src/sw.js`: Service worker source (plain JS, not type-checked). Its `__SW_CACHE_NAME__` placeholder is replaced with `draftpane-v<package.json version>` by the `draftpane-service-worker` plugin in `vite.config.ts`, which emits `/sw.js` on build and serves it in dev. Bump the version to retire old caches.
  - `src/styles.css`: CSS styling, theme definitions (`light` / `dark`), CSS variables, CodeMirror overrides.
- `tests/`: Automated unit test suites run with Vitest.
  - `tests/render.test.ts`: Markdown parsing, task lists, unclosed tag-like text, and HTML/XSS sanitization rules (runs in `jsdom`).
  - `tests/render-lazy-math.test.ts` / `tests/render-math-fallback.test.ts`: KaTeX is imported only for documents with math (once), and a failed import falls back to escaped source and retries.
  - `tests/storage.test.ts`: `DraftStore` operations, compressed bodies and legacy migration, recovery from corrupt JSON, untitled naming, settings validation.
  - `tests/draft-codec.test.ts`: Draft encoding round-trips (length parity, emoji, lone surrogates) and storage-safe output.
  - `tests/files.test.ts`: Picker options, `<input type="file">` fallback, launch queue, folder listing, and untitled file creation.
  - `tests/folder-tree.test.ts`: Folder tree rows: folders-first nesting, collapsed folders hiding their contents, ancestor reveal.
  - `tests/sw-build.test.ts`: Service worker cache name injection (runs in `node`).
  - `src/toolbar.ts`: Formatting toolbar (`createToolbar`): buttons built from `FORMAT_COMMANDS`, tooltips show shortcuts, roving tabindex, shown only in Write mode.
  - `tests/toolbar.test.ts`: Toolbar buttons, tooltips, enabled state, and keyboard navigation.
  - `tests/format.test.ts`: Formatting command toggling, links, line prefixes.
  - `tests/find.test.ts`: Find matching options, zero-length and invalid regexes, navigation and wrapping, count limits, replace and Replace All (undo, regex groups, read-only).
  - `tests/find-panel.test.ts`: Find panel UI: find as you type, count text, keyboard handling, error state, seeding, replace row, read-only, debounced refresh, shortcut mapping.
  - `tests/preview-find.test.ts`: Preview text flattening and DOM range mapping, find-only panel, block boundaries, math skipped, regex, seeding, focus restore, re-indexing.
  - `tests/loading.test.ts`: Loading overlay timing: the 1 s threshold, loads ending just under it, superseded loads, cancel, idempotent `done`.
  - `tests/stats.test.ts`: Word counting edge cases (links, HTML tags, hyphens) and reading time heuristics.
- `public/`: Static web assets (favicons, SVG icon, apple-touch-icon).

## Development Commands
- `npm run dev`: Starts Vite local development server with HMR.
- `npm run build`: Runs TypeScript compiler check (`tsc --noEmit`) and compiles static assets to `dist/` with Vite.
- `npm run preview`: Serves `dist/` bundle locally to inspect production output.
- `npm test`: Runs Vitest test suite once (`vitest run`).
- `npm run typecheck`: Runs strict TypeScript checking without emitting code (`tsc --noEmit`).
- `npm run deploy`: Builds and deploys static assets to Cloudflare Pages via Wrangler (`npm run build && wrangler deploy`).
- `npx vitest`: Runs Vitest in interactive watch mode during development.
- `npx vitest run tests/storage.test.ts`: Executes a single test suite.

## Code Conventions & Common Patterns
- **Module System**: Pure ES modules (`"type": "module"` in `package.json`). Strictly use **named exports**; avoid default exports.
- **TypeScript Guidelines**:
  - Enforces TypeScript 7 with `strict: true`, `noUncheckedIndexedAccess: true`, `noUnusedLocals: true`, and `noUnusedParameters: true`.
  - Enforces `verbatimModuleSyntax: true`: use explicit type imports:
    ```ts
    import type { Doc, SaveState } from './types';
    import { type Extension } from '@codemirror/state';
    ```
- **Naming Conventions**:
  - Files: lowercase kebab-case (`render.ts`, `storage.test.ts`).
  - Types / Interfaces / Classes: PascalCase (`DraftStore`, `MarkdownEditor`, `Doc`, `Settings`, `SaveState`).
  - Functions & Variables: camelCase (`onDocChange`, `saveDisk`, `nextUntitledName`, `supportsFileAccess`).
  - Constants: UPPER_SNAKE_CASE (`DRAFT_AUTOSAVE_MS`, `DISK_AUTOSAVE_MS`, `STORAGE_PREFIX`, `MOD_KEY`).
  - CSS Custom Properties: `--` prefixed kebab-case (`--font-sans`, `--surface-raised`, `--text-primary`).
- **State Management**:
  - In-memory document state stored in `doc: Doc` (`DraftDoc` | `FileDoc`).
  - Autosave state tracked by `saveState: SaveState` (`'saved' | 'dirty' | 'saving' | 'error'`) and reflected on DOM (`#status-pill[data-state]`).
  - `localStorage` key schema:
    - `draftpane:settings`: JSON UI settings (`theme`, `mode`, `view`).
    - `draftpane:drafts`: JSON index (`{ activeId: string, drafts: DraftMeta[] }`).
    - `draftpane:body:<id>`: Encoded body of an individual draft (`src/draft-codec.ts`). Pre-0.4.3 plain-text `draftpane:draft:<id>` bodies are migrated on load.
  - IndexedDB schema: `draftpane` database, `handles` object store, key `active-file` holding `{ handle, name }` and key `active-folder` holding the open folder's `FileSystemDirectoryHandle`.
- **Dependency Injection**:
  - `DraftStore` accepts a `Storage` interface in its constructor (`new DraftStore(storage)`). Production passes `localStorage`; tests inject an in-memory `Map`-backed `Storage` stub (`freshStorage()`), allowing fast, isolated testing without mocking globals.
- **Async & Concurrency Patterns**:
  - Sequential disk writes: disk operations are serialized onto a single promise mutex (`diskWrite = diskWrite.then(...)`) to prevent race conditions.
  - Native `Promise.withResolvers<T>()` used to bridge callback APIs (e.g., IndexedDB transaction in `withStore()`).
  - Cancellation handling: `isAbort(err)` checks `DOMException.name === 'AbortError'` to cleanly handle user-cancelled file pickers without throwing.
- **Error Handling**:
  - `describeError(error)` maps `DOMException` error names (`NotAllowedError`, `NotFoundError`, `QuotaExceededError`) to user-facing messages.
  - Permission requests: Chromium requires user gestures for write access. If a background autosave fails with `NotAllowedError`, an interactive toast notification prompts the user to grant permission.
- **DOM & UI Patterns**:
  - Strict element lookup using `byId<T extends HTMLElement>(id: string): T` in `src/ui.ts` (throws immediately if the element is not found).
  - Modal confirmations use the native HTML5 `<dialog>` API via `confirmDialog()` returning `Promise<boolean>`.
  - Popovers use the native HTML Popover API (`popover="auto"` on `#file-popover`).
  - All rendered Markdown HTML is passed through `DOMPurify.sanitize()` before being assigned to `innerHTML`.
  - Initial theme flash prevented by a synchronous inline `<script>` in `<head>` of `index.html`.

## Important Files
- `src/main.ts`: Central application orchestrator, state machine, event listeners, and popover handlers.
- `src/editor.ts`: CodeMirror 6 setup, Markdown highlighting, keybindings, and dynamic compartments.
- `src/render.ts`: Markdown parsing pipeline (`markdown-it` + task list extension + `DOMPurify` hook).
- `src/storage.ts`: `DraftStore` persistence layer, draft index management, and fallback recovery.
- `src/files.ts`: File System Access API integration, permission checking, fallback file I/O, and IndexedDB persistence.
- `src/ui.ts`: UI helper utilities (DOM lookup, native dialog modal, toasts, formatters).
- `package.json`: Project metadata, scripts, engine restrictions (`node >=22.12`), and dependencies.
- `vite.config.ts`: Vite bundler configuration (`build.target: 'es2022'`, service worker plugin) and Vitest configuration (`test.environment: 'happy-dom'`).
- `tsconfig.json`: Strict TypeScript compiler configuration.
- `wrangler.jsonc`: Cloudflare Pages / Workers static assets deployment configuration.
- `index.html`: Main HTML entry point, containing semantic DOM structure, popover, dialog, and pre-paint theme script.

## Runtime/Tooling Preferences
- **Runtime**: Node.js `22.x` or newer (enforced by `.node-version: 22` and `package.json` `"node": ">=22.12"`).
- **Package Manager**: **npm** (tracked with `package-lock.json`, lockfile v3). Do not use Yarn, pnpm, or Bun.
- **Bundler**: **Vite 8** targeting `es2022`.
- **Tooling Constraints**:
  - No ESLint, Prettier, or Biome configurations are present.
  - Code validity and quality are enforced strictly through the TypeScript compiler (`tsc --noEmit` runs as a pre-build check) and Vitest.
  - Maintain strict typing: satisfy all `noUncheckedIndexedAccess` and `verbatimModuleSyntax` rules without using `any` or `@ts-ignore`.

## Testing & QA
- **Test Framework**: **Vitest** (`^5.1.1`).
- **Environment**:
  - Default environment: `happy-dom` (defined in `vite.config.ts`).
  - DOMPurify test environment: `tests/render.test.ts` overrides environment to `jsdom` via `// @vitest-environment jsdom`.
- **Scope & Coverage**:
  - **Covered by Tests**: Pure logic, persistence, parsing, and security:
    - Markdown rendering, GFM task lists, link formatting, and XSS sanitization (`tests/render.test.ts`).
    - Storage CRUD, compressed bodies, legacy migration, corruption recovery, recency ordering, untitled draft collision, settings validation (`tests/storage.test.ts`, `tests/draft-codec.test.ts`).
    - Folder listing order, filtering and truncation, and collapsible tree rows (`tests/files.test.ts`, `tests/folder-tree.test.ts`).
    - Word count calculations and reading time estimates (`tests/stats.test.ts`).
  - **Not Covered by Automated Tests (Manual / Browser QA)**:
    - CodeMirror UI editor interactions, keybindings, and DOM layout.
    - Chromium File System Access API picker prompts and disk operations.
    - Drag-and-drop file import and native `<dialog>` transitions.
- **Running Tests**:
  ```bash
  npm test                         # Run all unit tests once
  npx vitest                       # Run tests in watch mode
  npx vitest run tests/render.test.ts  # Run a single test file
  npm run typecheck                # Run static type checking across src/ and vite.config.ts
  ```
