# DraftPane

A minimalist, client-side Markdown viewer and editor. No backend, no accounts, no telemetry — drafts live in your browser, disk files open straight from the File System Access API, and everything renders locally.

Live at [draftpane.houlton.dev](https://draftpane.houlton.dev).

## Features

- **Browser drafts** — a scratchpad that autosaves to `localStorage` (debounced 400 ms, plus <kbd>Ctrl/Cmd+S</kbd>). Multiple drafts with a switcher in the File Details popover.
- **Disk files** — open `.md` files with the File System Access API, edit, and save straight back to disk (debounced 1000 ms). Content never touches `localStorage`. Reopens the last file on return; watches for external changes.
- **Write mode** — CodeMirror 6 with a hybrid live preview: Markdown syntax in your writing face, rendered-formatted emphasis for the rest.
- **Read mode** — full formatted preview (<kbd>Ctrl/Cmd+E</kbd> toggles), with a **Raw** switch to see the plain Markdown source instead.
- **File Details popover** — rename (via `handle.move()` on disk, visual-only otherwise), Change Location (Save As), link status, drafts, import/export, storage usage, danger zone.
- **Stats** — live word count and reading time in the footer.
- **Themes & Settings** — system, light, and dark themes (with a pre-paint inline script so dark mode never flashes), plus a bottom-right Settings menu for theme, default mode (`Auto` opens empty docs in Write and non-empty docs in Read), default view, and app installation.
- **System fonts** — native system sans, serif, and monospace stacks with zero external or bundled font downloads.
- **Chrome / PWA installable** — includes a web app manifest and service worker so Chrome can prompt to install DraftPane as a standalone app (or manually from Settings).
- **Sanitized HTML** — markdown-it output runs through DOMPurify; external links get `rel="noopener"`.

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
| `draftpane:draft:<id>` | One draft's text body |
| `draftpane:settings` | `{"theme","defaultMode","defaultView"}` |
| `draftpane:app_install` | `"installed"` or `"denied_by_user"` |
| IDB `draftpane` store | Remembered disk-file handle for session restore |

"Clear from Browser" removes every `draftpane:*` key and the IDB entry.
