import 'katex/dist/katex.min.css';
import './styles.css';

import { MarkdownEditor } from './editor';
import { renderMarkdown } from './render';
import { countWords, readingMinutes } from './stats';
import { debounce } from './debounce';
import {
  DraftStore,
  clearBrowserData,
  loadReopenDismissed,
  loadSettings,
  resolveModeForContent,
  saveReopenDismissed,
  saveSettings,
  storageBytes,
  type DefaultModePreference,
  type Mode,
  type Settings,
  type ThemePreference,
  type View,
} from './storage';
import {
  MAX_FOLDER_FILES,
  chooseFileFallback,
  createUntitledFile,
  downloadText,
  ensureWritePermission,
  forgetFile,
  forgetFolder,
  isDirectoryHandle,
  isFileHandle,
  isMarkdownName,
  listMarkdownFiles,
  pickFileToOpen,
  pickFolder,
  pickSaveTarget,
  recallFile,
  recallFolder,
  rememberFile,
  rememberFolder,
  setupLaunchQueue,
  supportsFileAccess,
  supportsFolderAccess,
  writeText,
  type FolderEntry,
} from './files';
import { ancestorFolders, folderRows, type FolderRow } from './folder-tree';
import { createInstallController } from './pwa';
import { createToolbar } from './toolbar';
import { findShortcut } from './find-panel';
import { PreviewFind, previewPlaceholder } from './preview-find';
import { LoadingIndicator } from './loading';
import { MOD_KEY, byId, confirmDialog, formatBytes, notify, timeAgo } from './ui';

interface DraftDoc {
  kind: 'draft';
  id: string;
}
interface FileDoc {
  kind: 'file';
  handle: FileSystemFileHandle;
  /** DraftPane name; the on-disk name stays whatever `handle.name` is. */
  name: string;
  lastModified: number;
  /** On-disk content at the last write or read; drives the dirty check. */
  savedText: string;
}
type Doc = DraftDoc | FileDoc;
type SaveState = 'saved' | 'dirty' | 'saving' | 'error';
interface OpenFolder {
  handle: FileSystemDirectoryHandle;
  /** Null until the first listing finishes. */
  files: FolderEntry[] | null;
  truncated: boolean;
  /** Path of the open disk file within the folder, when it lies inside it. */
  currentPath: string | null;
  /** Paths of expanded subfolders; folders start collapsed except around the open file. */
  expanded: Set<string>;
  /** Access lapsed since the last session; listing waits for the user to allow it again. */
  needsPermission: boolean;
}

const DRAFT_AUTOSAVE_MS = 400;
const DISK_AUTOSAVE_MS = 1000;
const STATS_DEBOUNCE_MS = 150;
const DEFAULT_EDITOR_WIDTH = 720;
const MAX_MATH_FIT_STEPS = 8;
/** Bisection steps when fitting a table's math: precision is the widest formula / 2^n. */
const TABLE_FIT_STEPS = 10;
/** Sub-pixel slack before a formula counts as overflowing its container. */
const MATH_FIT_TOLERANCE_PX = 0.5;
/** Scale slightly below the exact fit so rounding never clips the last glyph. */
const MATH_FIT_MARGIN = 0.995;

const store = new DraftStore(localStorage);
const settings: Settings = loadSettings(localStorage);
const editor = new MarkdownEditor(byId('editor'), onDocChange, byId('find-host'));
const toolbar = createToolbar(byId('format-toolbar'), () => editor.view);

let doc: Doc = { kind: 'draft', id: store.active.id };
let currentMode: Mode = 'write';
let currentView: View = settings.defaultView;
let saveState: SaveState = 'saved';
let saveError: string | null = null;
let diskWrite: Promise<void> = Promise.resolve();
/** True from the moment a disk write is queued until its chain settles. */
let diskWritePending = false;
let watcher: FileSystemObserver | null = null;
let watcherActive = false;
let resolvingExternal = false;
let clearingBrowser = false;
let launchedFromFile = false;
let folder: OpenFolder | null = null;
let folderScan = 0;
const saveDraftSoon = debounce(() => saveDraft(), DRAFT_AUTOSAVE_MS);
const saveDiskSoon = debounce(() => {
  void saveDisk();
}, DISK_AUTOSAVE_MS);
const statsSoon = debounce(() => updateStats(), STATS_DEBOUNCE_MS);

const popover = byId<HTMLDivElement>('file-popover');
const settingsButton = byId<HTMLButtonElement>('settings-button');
const settingsPopover = byId<HTMLDivElement>('settings-popover');
const installBanner = byId('install-banner');
const preview = byId('preview');
/** Find in the rendered preview; shares the query with the editor's find. */
const previewFind = new PreviewFind(preview, byId('preview-find-host'), editor.sharedFindMemory);
const canvas = byId('canvas');
const loadingOverlay = byId('loading-overlay');
const loadingStatus = byId('loading-status');
/** Everything that can change the open document; made inert while the loading overlay shows. */
const loadingInert = [byId('editor'), preview, byId('find-dock'), byId('format-toolbar')];
let refocusAfterLoading = false;
/** Covers the text area while a document load runs past `LOADING_DELAY_MS`. */
const loading = new LoadingIndicator({
  show: () => {
    const active = document.activeElement;
    refocusAfterLoading = active !== null && loadingInert.some((region) => region.contains(active));
    for (const region of loadingInert) region.inert = true;
    canvas.setAttribute('aria-busy', 'true');
    loadingOverlay.hidden = false;
    loadingStatus.textContent = 'Loading document…';
  },
  hide: () => {
    for (const region of loadingInert) region.inert = false;
    canvas.removeAttribute('aria-busy');
    loadingOverlay.hidden = true;
    loadingStatus.textContent = '';
    // Going inert dropped focus to the page; give it back unless the user has moved on.
    const active = document.activeElement;
    if (refocusAfterLoading && (active === null || active === document.body) && currentMode === 'write') editor.focus();
    refocusAfterLoading = false;
  },
});

const installController = createInstallController({
  storage: localStorage,
  onAvailabilityChange: () => refreshSettingsPopover(),
  onPromptOnLoad: () => {
    installBanner.hidden = false;
  },
  onInstalled: () => {
    installBanner.hidden = true;
    refreshSettingsPopover();
    notify('DraftPane installed');
  },
});
// ── Chrome: filename, status, footer ──────────────────────────────────────────

function statusText(state: SaveState): string {
  if (doc.kind === 'draft') {
    return { saved: 'Saved to Browser', dirty: 'Unsaved changes', saving: 'Saving…', error: 'Save failed' }[state];
  }
  return { saved: 'Synced to Disk', dirty: 'Unsaved changes', saving: 'Saving…', error: 'Save failed' }[state];
}

function setSaveState(state: SaveState, error?: string | null): void {
  saveState = state;
  saveError = state === 'error' ? (error ?? 'Something went wrong') : null;
  byId('status-text').textContent = saveError ?? statusText(state);
  byId('file-name').textContent = displayName();
  document.title = `${displayName()} · DraftPane`;
}

function displayName(): string {
  return doc.kind === 'draft' ? store.active.name : doc.name;
}

function updateStats(): void {
  const words = countWords(editor.text);
  byId('stat-words').textContent = String(words);
  byId('stat-time').textContent = String(readingMinutes(words));
}

function afterLoad(): void {
  currentMode = resolveModeForContent(editor.text, settings.defaultMode);
  currentView = settings.defaultView;
  applyMode();
  preview.scrollTop = 0;
  updateStats();
  setSaveState(doc.kind === 'file' ? (fileDirty() ? 'dirty' : 'saved') : 'saved');
  if (popover.matches(':popover-open')) refreshPopover();
}

function fileDirty(): boolean {
  return doc.kind === 'file' && editor.text !== doc.savedText;
}

// ── Saving ────────────────────────────────────────────────────────────────────

function onDocChange(): void {
  if (doc.kind === 'file') {
    setSaveState(fileDirty() ? 'dirty' : 'saved');
    if (fileDirty()) saveDiskSoon.schedule();
  } else {
    saveDraftSoon.schedule();
  }
  statsSoon.schedule();
}

function saveDraft(): void {
  if (doc.kind !== 'draft') return;
  try {
    store.write(doc.id, editor.text);
    setSaveState('saved');
  } catch (error) {
    setSaveState('error', describeError(error));
  }
}

/** Saves a dirty draft immediately; returns false when the write failed. */
function flushDraft(): boolean {
  saveDraftSoon.cancel();
  if (doc.kind !== 'draft' || !isDraftDirty()) return true;
  saveDraft();
  return saveState !== 'error';
}

function isDraftDirty(): boolean {
  return doc.kind === 'draft' && editor.text !== store.read(doc.id);
}

async function saveDisk(): Promise<void> {
  const target = doc;
  if (target.kind !== 'file') return;
  const text = editor.text;
  if (text === target.savedText) return;
  setSaveState('saving');
  diskWritePending = true;
  diskWrite = diskWrite.then(() => writeDisk(target, text)).finally(() => {
    diskWritePending = false;
  });
  await diskWrite;
}

async function writeDisk(target: FileDoc, text: string): Promise<void> {
  try {
    const lastModified = await writeText(target.handle, text);
    target.savedText = text;
    target.lastModified = lastModified;
    if (doc === target) setSaveState(fileDirty() ? 'dirty' : 'saved');
  } catch (error) {
    if (doc !== target) return;
    setSaveState('error', describeError(error));
    if (isPermissionError(error)) {
      notify(`${MOD_KEY}+S needs permission to write to disk`, {
        label: 'Allow writing',
        run: () => grantAndSave(),
      });
    }
  }
}

async function grantAndSave(): Promise<void> {
  if (doc.kind !== 'file') return;
  if (!(await ensureWritePermission(doc.handle))) {
    notify('Write access was not granted');
    return;
  }
  void saveDisk();
}

function describeError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return 'Permission to save was denied';
    if (error.name === 'NotFoundError') return 'The file is no longer on disk';
    if (error.name === 'QuotaExceededError') return 'Browser storage is full';
  }
  return error instanceof Error ? error.message : 'Something went wrong';
}

function isPermissionError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotAllowedError';
}

function saveNow(): void {
  if (doc.kind === 'draft') {
    flushDraft();
  } else {
    saveDiskSoon.cancel();
    void saveDisk();
  }
}

// ── Opening / switching documents ─────────────────────────────────────────────

/**
 * Flushes the current document and stops watching its file. Returns false when
 * the user declined to discard unsaved work.
 */
async function leaveCurrent(): Promise<boolean> {
  if (doc.kind === 'draft') {
    if (!flushDraft()) {
      return confirmDialog({
        title: 'Discard unsaved changes?',
        body: 'Browser storage is full, so your last edits could not be saved. Discard them and continue?',
        confirmLabel: 'Discard changes',
        danger: true,
      });
    }
    return true;
  }
  saveDiskSoon.cancel();
  if (fileDirty()) await saveDisk();
  if (fileDirty()) {
    const discard = await confirmDialog({
      title: 'Discard unsaved changes?',
      body: `“${doc.name}” has changes that could not be written to disk. Discard them and continue?`,
      confirmLabel: 'Discard changes',
      danger: true,
    });
    if (!discard) return false;
  }
  unwatch();
  await forgetFile();
  return true;
}

/**
 * Bumped by every document load and by every switch the user makes to a draft, so a
 * slower, older load never replaces what the user chose after it.
 */
let openGeneration = 0;

/** Abandons any document load in progress (and its loading overlay). */
function supersedeLoads(): void {
  openGeneration++;
  loading.cancel();
}

async function openHandle(handle: FileSystemFileHandle, customName?: string): Promise<boolean> {
  if (!isMarkdownName(handle.name)) {
    notify(`“${handle.name}” isn’t a Markdown or text file`);
    return false;
  }
  const generation = ++openGeneration;
  const loaded = loading.begin();
  try {
    let file: File;
    try {
      file = await handle.getFile();
    } catch (error) {
      if (generation === openGeneration) notify(describeError(error));
      return false;
    }
    // Read before leaving the current document, so a failed read leaves it untouched.
    let text: string;
    try {
      text = await file.text();
    } catch (error) {
      if (generation === openGeneration) notify(`Could not read “${handle.name}”: ${describeError(error)}`);
      return false;
    }
    if (generation !== openGeneration) return false;
    if (!(await leaveCurrent()) || generation !== openGeneration) return false;
    const name = customName ?? handle.name;
    doc = { kind: 'file', handle, name, lastModified: file.lastModified, savedText: text };
    editor.load(text);
    // The text is in; remembering the file for next launch must not keep the editor blocked.
    // afterLoad() sets the new mode and focuses the editor itself, so skip the overlay's
    // refocus (it would use the old mode). This load is current: the check above passed and
    // every newer load or supersede bumps openGeneration.
    refocusAfterLoading = false;
    loaded();
    watch(handle);
    await rememberFile({ handle, name });
    saveReopenDismissed(localStorage, false);
    if (generation !== openGeneration) return false;
    afterLoad();
    return true;
  } finally {
    loaded();
  }
}

function showDraft(id: string): void {
  doc = { kind: 'draft', id };
  store.activate(id);
  editor.load(store.read(id));
  afterLoad();
}

async function switchDraft(id: string): Promise<void> {
  // Choosing a draft, even the one already shown, abandons a document still loading.
  supersedeLoads();
  if (doc.kind === 'draft' && doc.id === id) return;
  if (!(await leaveCurrent())) return;
  showDraft(id);
}

async function newDraft(): Promise<void> {
  supersedeLoads();
  if (!(await leaveCurrent())) return;
  store.create();
  showDraft(store.active.id);
}

async function importAsDraft(file: File): Promise<void> {
  if (!isMarkdownName(file.name)) {
    notify(`“${file.name}” isn’t a Markdown or text file`);
    return;
  }
  const generation = ++openGeneration;
  const loaded = loading.begin();
  try {
    let text: string;
    try {
      text = await file.text();
    } catch (error) {
      if (generation === openGeneration) notify(`Could not read “${file.name}”: ${describeError(error)}`);
      return;
    }
    if (generation !== openGeneration) return;
    if (!(await leaveCurrent()) || generation !== openGeneration) return;
    try {
      store.create(file.name, text);
      showDraft(store.active.id);
    } catch (error) {
      notify(describeError(error));
    }
  } finally {
    loaded();
  }
}

async function importFile(): Promise<void> {
  if (supportsFileAccess) {
    try {
      const handle = await pickFileToOpen();
      if (handle) await openHandle(handle);
      return;
    } catch {
      // Fall back to <input type="file"> when showOpenFilePicker is unsupported at runtime.
    }
  }
  const file = await chooseFileFallback();
  if (file) await importAsDraft(file);
}

async function changeLocation(): Promise<void> {
  if (!supportsFileAccess || doc.kind !== 'file' && !isDraftDirty() && editor.text === '') return;
  const suggested = displayName();
  const handle = await pickSaveTarget(suggested);
  if (!handle) return;
  const text = editor.text;
  const previous = doc;
  try {
    const lastModified = await writeText(handle, text);
    if (previous.kind === 'draft') store.remove(previous.id);
    if (previous.kind === 'file') unwatch();
    doc = { kind: 'file', handle, name: handle.name, lastModified, savedText: text };
    watch(handle);
    await rememberFile({ handle, name: handle.name });
    saveReopenDismissed(localStorage, false);
    setSaveState('saved');
    notify('Saved to disk — the document is now synced with that file');
  } catch (error) {
    notify(`Could not save: ${describeError(error)}`);
  }
}

async function exportFile(): Promise<void> {
  const name = displayName();
  const text = editor.text;
  if (!supportsFileAccess) {
    downloadText(name, text);
    return;
  }
  try {
    const handle = await pickSaveTarget(name);
    if (!handle) return;
    await writeText(handle, text);
    notify('Exported');
  } catch (error) {
    notify(`Export failed: ${describeError(error)}`);
  }
}

async function closeFile(): Promise<void> {
  if (doc.kind !== 'file') return;
  supersedeLoads();
  if (!(await leaveCurrent())) return;
  showDraft(store.active.id);
}

// ── Folders ───────────────────────────────────────────────────────────────────

async function chooseFolder(): Promise<void> {
  try {
    const handle = await pickFolder();
    if (handle) await openFolder(handle);
  } catch (error) {
    notify(`Could not open the folder: ${describeError(error)}`);
  }
}

/** The listing lives in the file menu, so opening a folder shows the menu. */
async function openFolder(handle: FileSystemDirectoryHandle): Promise<void> {
  folder = { handle, files: null, truncated: false, currentPath: null, expanded: new Set(), needsPermission: false };
  await rememberFolder(handle);
  if (popover.matches(':popover-open')) refreshPopover();
  else popover.showPopover();
}

function closeFolder(): void {
  folder = null;
  void forgetFolder();
  renderFolder();
}

/** Re-lists the folder; runs whenever the file menu refreshes so renames and outside edits show up. */
async function scanFolder(): Promise<void> {
  const target = folder;
  if (!target || target.needsPermission) return;
  const generation = ++folderScan;
  const current = doc;
  try {
    const listing = await listMarkdownFiles(target.handle);
    const path = current.kind === 'file' ? await target.handle.resolve(current.handle) : null;
    if (generation !== folderScan || folder !== target) return;
    target.files = listing.files;
    target.truncated = listing.truncated;
    const currentPath = path?.join('/') ?? null;
    // Reveal a newly opened file; folders the user collapsed around it later stay collapsed.
    if (currentPath !== null && currentPath !== target.currentPath) {
      for (const ancestor of ancestorFolders(currentPath)) target.expanded.add(ancestor);
    }
    target.currentPath = currentPath;
  } catch (error) {
    if (generation !== folderScan || folder !== target) return;
    if (isPermissionError(error)) {
      target.needsPermission = true;
    } else {
      target.files ??= [];
      notify(`Could not read “${target.handle.name}”: ${describeError(error)}`);
    }
  }
  renderFolder();
}

async function allowFolderAccess(): Promise<void> {
  const target = folder;
  if (!target) return;
  if (!(await ensureWritePermission(target.handle))) {
    notify('Access to the folder was not granted');
    return;
  }
  if (folder !== target) return;
  target.needsPermission = false;
  renderFolder();
  await scanFolder();
}

async function newFolderFile(): Promise<void> {
  const target = folder;
  if (!target) return;
  if (!(await ensureWritePermission(target.handle))) {
    notify('Write access was not granted');
    return;
  }
  let handle: FileSystemFileHandle;
  try {
    handle = await createUntitledFile(target.handle);
  } catch (error) {
    notify(`Could not create a file: ${describeError(error)}`);
    return;
  }
  await openHandle(handle);
}

// ── Renaming ──────────────────────────────────────────────────────────────────

async function renameTo(rawName: string): Promise<void> {
  const name = rawName.trim();
  if (name === '' || /[\\/:*?"<>|]/.test(name)) {
    showRenameHint('A filename can’t contain \\ / : * ? " < > |');
    return;
  }
  if (doc.kind === 'draft') {
    store.rename(doc.id, name);
    setSaveState(saveState === 'error' ? 'error' : 'saved');
    if (!popover.hidden) refreshPopover();
    return;
  }
  if (!('move' in doc.handle)) {
    doc.name = name;
    await rememberFile({ handle: doc.handle, name });
    showRenameHint(`Renamed in DraftPane only — on disk the file is still “${doc.handle.name}”`);
    setSaveState(saveState);
    return;
  }
  try {
    if (!(await ensureWritePermission(doc.handle))) throw new DOMException('Permission denied', 'NotAllowedError');
    await doc.handle.move!(name);
    doc.name = name;
    await rememberFile({ handle: doc.handle, name });
    showRenameHint('');
    setSaveState(saveState);
    if (folder) void scanFolder();
  } catch {
    showRenameHint('Renaming on disk failed — nothing was changed');
  }
}

function showRenameHint(message: string): void {
  const hint = byId('rename-hint');
  hint.textContent = message;
  hint.hidden = message === '';
}

// ── Deleting and clearing browser storage ────────────────────────────────────

/**
 * Deletes a browser draft after confirmation. Only when that draft is the open document
 * does the editor move on (to the most recent remaining draft, or a fresh one if it was
 * the last); deleting any other draft leaves the open document and its pending autosave alone.
 */
async function deleteDraft(id: string): Promise<void> {
  const draft = store.list().find((d) => d.id === id);
  if (!draft) return;
  const confirmed = await confirmDialog({
    title: 'Delete this draft?',
    body: `“${draft.name}” will be permanently removed from browser storage. Files on disk are never touched.`,
    confirmLabel: 'Delete Draft',
    danger: true,
  });
  // The open document may have changed while the dialog was up; decide from the state now.
  if (!confirmed || !store.has(id)) return;
  if (doc.kind === 'draft' && doc.id === id) {
    saveDraftSoon.cancel();
    store.remove(id);
    showDraft(store.active.id);
    return;
  }
  store.remove(id);
  if (popover.matches(':popover-open')) refreshPopover();
}

async function clearBrowser(): Promise<void> {
  const drafts = store.list().length;
  const confirmed = await confirmDialog({
    title: 'Clear DraftPane from this browser?',
    body: `All ${drafts} browser draft${drafts === 1 ? '' : 's'}, the theme and view settings, and the remembered file and folder links will be removed. Files on disk are never touched.`,
    confirmLabel: 'Clear from Browser',
    danger: true,
  });
  if (!confirmed) return;
  saveDraftSoon.cancel();
  saveDiskSoon.cancel();
  diskWrite = Promise.resolve();
  clearingBrowser = true;
  clearBrowserData(localStorage);
  await forgetFile();
  await forgetFolder();
  location.reload();
}

// ── External file changes ─────────────────────────────────────────────────────

/** Watches for edits made outside DraftPane (e.g. in VS Code). */
function watch(handle: FileSystemFileHandle): void {
  unwatch();
  if (window.FileSystemObserver) {
    try {
      watcher = new window.FileSystemObserver(() => {
        void checkExternal();
      });
      watcher.observe(handle).catch(() => undefined);
      watcherActive = true;
    } catch {
      watcher = null;
    }
  }
}

function unwatch(): void {
  watcher?.disconnect();
  watcher = null;
  watcherActive = false;
}

/** Serves both the observer and the focus/visibility fallback. */
async function checkExternal(): Promise<void> {
  const target = doc;
  if (target.kind !== 'file' || resolvingExternal || diskWritePending) return;
  let file: File;
  try {
    file = await target.handle.getFile();
  } catch {
    return;
  }
  if (doc !== target) return;
  if (file.lastModified === target.lastModified) return;
  const text = await file.text();
  if (doc !== target) return;
  target.lastModified = file.lastModified;
  if (text === target.savedText) return;
  resolvingExternal = true;
  try {
    if (editor.text === target.savedText) {
      // Clean editor: adopt the disk version without interrupting the user.
      target.savedText = text;
      editor.load(text, true);
      setSaveState('saved');
    } else {
      await resolveExternal(target, text);
    }
  } finally {
    resolvingExternal = false;
  }
}

async function resolveExternal(target: FileDoc, diskText: string): Promise<void> {
  const reload = await confirmDialog({
    title: 'File changed on disk',
    body: `“${target.handle.name}” was modified outside DraftPane. Reload from disk, or keep your current draft (saving again will overwrite the file)?`,
    confirmLabel: 'Reload from Disk',
    cancelLabel: 'Keep My Draft',
  });
  if (reload) {
    target.savedText = diskText;
    editor.load(diskText, true);
    setSaveState('saved');
  } else {
    // Keep the draft: adopt the disk state and let the next save overwrite it.
    target.savedText = diskText;
    setSaveState('dirty');
    saveDiskSoon.schedule();
  }
}



// ── Modes, view and theme ─────────────────────────────────────────────────────

function applyMode(): void {
  const root = document.documentElement;
  root.dataset.mode = currentMode;
  root.dataset.view = currentView;
  const formattedVisible = currentMode === 'read' && currentView === 'formatted';
  preview.hidden = !formattedVisible;
  byId('editor').hidden = formattedVisible;
  const findFocused = editor.findHasFocus() || previewFind.hasFocus();
  editor.present({ raw: currentView === 'raw', readOnly: currentMode === 'read' });
  toolbar.setEnabled(currentMode === 'write');
  if (formattedVisible) void refreshPreview();
  updateEditorWidth();
  if (currentMode === 'write') editor.focus();
  // An open find panel follows the switch between the editor and the rendered preview.
  if (formattedVisible && editor.isFindOpen()) {
    editor.closeFind();
    previewFind.open({ seed: false, focus: findFocused });
  } else if (!formattedVisible && previewFind.isOpen) {
    previewFind.close({ restoreFocus: false });
    editor.reopenFind(findFocused);
  }
  for (const option of document.querySelectorAll<HTMLButtonElement>('.pill-option')) {
    option.setAttribute('aria-checked', option.dataset.mode === currentMode ? 'true' : 'false');
  }
  for (const option of document.querySelectorAll<HTMLButtonElement>('.view-option')) {
    option.setAttribute('aria-checked', option.dataset.view === currentView ? 'true' : 'false');
  }
  setSaveState(saveState);
}

function setMode(mode: Mode): void {
  if (mode === currentMode) return;
  currentMode = mode;
  applyMode();
}

function setView(view: View): void {
  if (view === currentView) return;
  currentView = view;
  applyMode();
}

function toggleMode(): void {
  setMode(currentMode === 'read' ? 'write' : 'read');
}

let previewGeneration = 0;

/**
 * Rendering is async because KaTeX is loaded on demand, so only the latest request may
 * write to the preview. Stale content is cleared first so another document never shows
 * while math is loading.
 */
async function refreshPreview(): Promise<void> {
  if (preview.hidden) return;
  const generation = ++previewGeneration;
  const source = editor.text;
  if (source === '') {
    preview.replaceChildren(previewPlaceholder('Nothing to read yet.'));
    return;
  }
  preview.replaceChildren();
  const html = await renderMarkdown(source);
  if (generation !== previewGeneration || preview.hidden) return;
  preview.innerHTML = html;
  updateEditorWidth();
}

/**
 * Lets a wide document use more of the window, then scales display math that still
 * cannot fit. Horizontal scrolling is disabled in the preview, so anything left
 * over must shrink rather than show a scrollbar.
 */
function updateEditorWidth(): void {
  canvas.style.removeProperty('--editor-width');
  if (preview.hidden) return;
  const formulas = displayFormulas();
  for (const { formula } of formulas) formula.style.zoom = '';
  const padding = horizontalPadding(preview);
  const natural = formulaWidths(formulas);
  const tables = [...preview.querySelectorAll<HTMLTableElement>('table')];
  const tableExtra = tableWidthDeficit(tables);
  let needed = DEFAULT_EDITOR_WIDTH;
  for (const width of natural) needed = Math.max(needed, width + padding);
  if (tableExtra > 0) needed = Math.max(needed, preview.getBoundingClientRect().width + tableExtra);
  if (needed > DEFAULT_EDITOR_WIDTH) {
    canvas.style.setProperty('--editor-width', `${Math.ceil(Math.min(needed, canvas.clientWidth))}px`);
  }
  fitDisplayMath(formulas, natural);
}

/**
 * How much wider the preview must be for every table to render at its natural width.
 * `max-width: 100%` clamps a table to the box it already has, so measure at `max-content`
 * with the cap removed. Comparing against the table's current container (which may be
 * indented inside a list or blockquote) keeps the deficit independent of the column.
 * Authored inline sizing wins over the measurement values and is restored afterwards;
 * a legacy HTML `width` attribute is used in place of `max-content` so it is not
 * overridden during measurement.
 */
function tableWidthDeficit(tables: HTMLTableElement[]): number {
  const available = tables.map((table) => {
    const container = table.parentElement;
    return container ? container.clientWidth - horizontalPadding(container) : 0;
  });
  const authored = tables.map((table) => ({
    width: table.style.getPropertyValue('width'),
    widthPriority: table.style.getPropertyPriority('width'),
    maxWidth: table.style.getPropertyValue('max-width'),
    maxWidthPriority: table.style.getPropertyPriority('max-width'),
  }));
  for (const table of tables) {
    const width = table.style.getPropertyValue('width');
    if (!width || width === 'auto') table.style.setProperty('width', attributeWidth(table) || 'max-content');
    if (!table.style.getPropertyValue('max-width')) table.style.setProperty('max-width', 'none');
  }
  const widths = tables.map((table) => table.getBoundingClientRect().width);
  tables.forEach((table, index) => {
    const saved = authored[index];
    if (!saved) return;
    table.style.setProperty('width', saved.width, saved.widthPriority);
    table.style.setProperty('max-width', saved.maxWidth, saved.maxWidthPriority);
  });
  let deficit = 0;
  tables.forEach((_, index) => {
    deficit = Math.max(deficit, (widths[index] ?? 0) - (available[index] ?? 0));
  });
  return deficit;
}

/**
 * The legacy HTML `width` attribute as a CSS length. Percentage widths scale with the
 * column, so they are measured at `100%` to keep the column from growing for them.
 */
function attributeWidth(table: HTMLTableElement): string {
  const value = table.getAttribute('width')?.trim() ?? '';
  if (/^\d+(?:\.\d+)?%$/.test(value)) return '100%';
  const match = /^(\d+(?:\.\d+)?)(?:px)?$/.exec(value);
  return match ? `${match[1] ?? ''}px` : '';
}

interface DisplayFormula {
  display: HTMLElement;
  formula: HTMLElement;
}

function displayFormulas(): DisplayFormula[] {
  const formulas: DisplayFormula[] = [];
  for (const display of preview.querySelectorAll<HTMLElement>('.katex-display')) {
    const formula = display.firstElementChild;
    if (formula instanceof HTMLElement) formulas.push({ display, formula });
  }
  return formulas;
}

/**
 * Formula widths at their current zoom, independent of the container. `scrollWidth` is
 * not usable here: KaTeX's struts overhang the box by a few pixels, and a shrink-to-fit
 * container (a table cell) narrows along with the formula, so it never reports a fit.
 */
function formulaWidths(formulas: DisplayFormula[]): number[] {
  for (const { display } of formulas) display.style.width = 'max-content';
  const widths = formulas.map(({ display }) => display.getBoundingClientRect().width);
  for (const { display } of formulas) display.style.width = '';
  return widths;
}

function horizontalPadding(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
}

/**
 * Display math cannot wrap, so scale down any formula wider than it may be. Room is
 * measured once, unscaled, so a container that shrinks with its content cannot feed
 * back. Formulas in tables are fitted per table, since a cell grows to fit its formula.
 */
function fitDisplayMath(formulas: DisplayFormula[], natural: number[]): void {
  const blocks: number[] = [];
  const tables = new Map<HTMLTableElement, number[]>();
  formulas.forEach(({ display }, index) => {
    const table = display.closest('table');
    if (!table) {
      blocks.push(index);
      return;
    }
    const group = tables.get(table);
    if (group) group.push(index);
    else tables.set(table, [index]);
  });
  const pick = <T>(items: T[], indexes: number[]): T[] => indexes.flatMap((index) => items[index] ?? []);
  const blockFormulas = pick(formulas, blocks);
  const room = blockFormulas.map(({ display }) => display.getBoundingClientRect().width);
  refineZoom(blockFormulas, room, pick(natural, blocks));
  for (const [table, group] of tables) fitTable(table, pick(formulas, group), pick(natural, group));
}

/**
 * Zoom is not perfectly linear for KaTeX output, so a few refinement steps converge on
 * each formula's fixed target width, starting from its unscaled `natural` width.
 */
function refineZoom(formulas: DisplayFormula[], targets: number[], natural: number[]): void {
  let widths = natural;
  for (let step = 0; step < MAX_MATH_FIT_STEPS; step++) {
    let scaled = false;
    formulas.forEach(({ formula }, index) => {
      const target = targets[index] ?? 0;
      const width = widths[index] ?? 0;
      if (target <= 0 || width <= target + MATH_FIT_TOLERANCE_PX) return;
      const current = parseFloat(formula.style.zoom) || 1;
      formula.style.zoom = String(current * (target / width) * MATH_FIT_MARGIN);
      scaled = true;
    });
    if (!scaled) break;
    widths = formulaWidths(formulas);
  }
}

/**
 * A table only needs its math scaled when it cannot fit its container. Search for the
 * largest width cap that lets it fit, scaling only the formulas wider than the cap, so
 * the overflow is shared between them and narrow formulas keep their size. Table width
 * grows with the cap and the container's width does not depend on the table, so the
 * search cannot feed back. If the table overflows even with its math almost gone, the
 * math is not what is in the way, so it keeps its natural size.
 */
function fitTable(table: HTMLTableElement, formulas: DisplayFormula[], natural: number[]): void {
  const container = table.parentElement;
  if (!container) return;
  const limit = container.clientWidth - horizontalPadding(container) + MATH_FIT_TOLERANCE_PX;
  const fitsWithCap = (cap: number): boolean => {
    formulas.forEach(({ formula }, index) => {
      const width = natural[index] ?? 0;
      formula.style.zoom = width > cap ? String((cap / width) * MATH_FIT_MARGIN) : '';
    });
    return table.getBoundingClientRect().width <= limit;
  };
  const widest = Math.max(0, ...natural);
  if (widest === 0 || fitsWithCap(widest)) return;
  let fits = widest / 2 ** TABLE_FIT_STEPS;
  if (!fitsWithCap(fits)) {
    fitsWithCap(widest);
    return;
  }
  let overflows = widest;
  for (let step = 0; step < TABLE_FIT_STEPS; step++) {
    const cap = (fits + overflows) / 2;
    if (fitsWithCap(cap)) fits = cap;
    else overflows = cap;
  }
  fitsWithCap(fits);
}

function applyTheme(): void {
  const root = document.documentElement;
  if (settings.theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = settings.theme;
  saveSettings(localStorage, settings);
  if (settingsPopover.matches(':popover-open')) refreshSettingsPopover();
}
// ── File details popover ──────────────────────────────────────────────────────

function refreshPopover(): void {
  const name = displayName();
  const renameInput = byId<HTMLInputElement>('rename-input');
  renameInput.value = name;
  renameInput.size = Math.min(44, Math.max(18, name.length + 2));
  byId('location-text').textContent = doc.kind === 'file' ? 'On Disk' : 'Browser Storage';
  const linkRow = byId('link-row');
  if (doc.kind === 'file') {
    const synced = !fileDirty() && saveState !== 'dirty';
    byId('link-badge').textContent = `${synced ? 'Synced' : 'Linked'} with “${doc.handle.name}”${synced ? ' ✓' : ''}`;
    linkRow.hidden = false;
  } else {
    linkRow.hidden = true;
  }
  const changeLocationButton = byId<HTMLButtonElement>('change-location');
  changeLocationButton.hidden = !supportsFileAccess;
  changeLocationButton.textContent = doc.kind === 'file' ? 'Change Location…' : 'Save to Disk…';
  changeLocationButton.disabled = doc.kind === 'draft' && !isDraftDirty() && editor.text === '';
  byId('draft-list').replaceChildren(
    ...store.list().map((draft) =>
      menuItem(
        draft.name,
        timeAgo(draft.updatedAt),
        doc.kind === 'draft' && doc.id === draft.id,
        () => {
          void switchDraft(draft.id);
        },
        () => {
          void deleteDraft(draft.id);
        },
      ),
    ),
  );
  const drafts = store.list();
  byId('storage-usage').textContent = `${drafts.length} draft${drafts.length === 1 ? '' : 's'} · ${formatBytes(
    storageBytes(localStorage),
  )}`;
  byId('danger-zone').hidden = doc.kind !== 'draft';
  showRenameHint(popoverRenameHint());
  renderFolder();
  void scanFolder();
}

const DELETE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

/**
 * A row in the draft or folder list; choosing it closes the menu. With `remove`, the row
 * also gets its own delete button beside (not inside) the row button, which closes the
 * menu before running it.
 */
function menuItem(
  label: string,
  detail: string,
  current: boolean,
  choose: () => void,
  remove?: () => void,
): HTMLLIElement {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'draft-item';
  if (current) button.ariaCurrent = 'true';
  const name = document.createElement('span');
  name.className = 'draft-item-name';
  name.textContent = label;
  const meta = document.createElement('span');
  meta.className = 'muted';
  meta.textContent = detail;
  button.append(name, meta);
  button.addEventListener('click', () => {
    popover.hidePopover();
    choose();
  });
  item.append(button);
  if (remove) {
    item.className = 'draft-row';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'draft-delete';
    del.title = 'Delete draft';
    del.setAttribute('aria-label', `Delete “${label}”`);
    del.innerHTML = DELETE_ICON;
    del.addEventListener('click', () => {
      popover.hidePopover();
      remove();
    });
    item.append(del);
  }
  return item;
}

function renderFolder(): void {
  byId('folder-section').hidden = folder === null;
  if (!folder) return;
  const { files, needsPermission, currentPath } = folder;
  byId('folder-name').textContent = folder.handle.name;
  byId('new-folder-file').hidden = needsPermission;
  byId('folder-allow').hidden = !needsPermission;
  const hint = byId('folder-hint');
  hint.textContent = folderHint(folder);
  hint.hidden = hint.textContent === '';
  const rows = needsPermission ? [] : folderRows(files ?? [], folder.expanded);
  byId('folder-list').replaceChildren(
    ...rows.map((row) => {
      if (row.kind === 'folder') return folderHeading(row);
      const current = doc.kind === 'file' && row.entry.path === currentPath;
      const item = menuItem(row.name, '', current, () => {
        void openHandle(row.entry.handle);
      });
      item.style.setProperty('--depth', String(row.depth));
      return item;
    }),
  );
}

const CHEVRON_ICON = '<svg class="folder-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>';
const FOLDER_ICON =
  '<svg class="folder-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></svg>';

function folderHeading(row: FolderRow): HTMLLIElement {
  const item = document.createElement('li');
  item.style.setProperty('--depth', String(row.depth));
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'folder-dir';
  button.ariaExpanded = String(row.expanded);
  button.dataset.folderPath = row.path;
  button.innerHTML = CHEVRON_ICON + FOLDER_ICON;
  const label = document.createElement('span');
  label.className = 'folder-dir-name';
  label.textContent = row.name;
  button.append(label);
  button.addEventListener('click', () => toggleFolder(row.path));
  item.append(button);
  return item;
}

function toggleFolder(path: string): void {
  if (!folder) return;
  if (!folder.expanded.delete(path)) folder.expanded.add(path);
  renderFolder();
  // Re-rendering replaced the heading; keep keyboard focus on it.
  for (const button of byId('folder-list').querySelectorAll<HTMLButtonElement>('.folder-dir')) {
    if (button.dataset.folderPath === path) button.focus();
  }
}

function folderHint({ files, needsPermission, truncated }: OpenFolder): string {
  if (needsPermission) return 'The browser needs permission to show this folder again.';
  if (files === null) return 'Reading folder…';
  if (files.length === 0) return 'No Markdown files in this folder.';
  return truncated ? `Showing the first ${MAX_FOLDER_FILES} Markdown files.` : '';
}

function popoverRenameHint(): string {
  if (doc.kind !== 'file') return '';
  if (!('move' in doc.handle)) {
    return `This browser can’t rename files on disk — renaming only affects the name shown in DraftPane (on disk: “${doc.handle.name}”)`;
  }
  return doc.name === doc.handle.name ? '' : `On disk this file is still named “${doc.handle.name}”`;
}



function positionPopover(): void {
  const area = byId('file-area').getBoundingClientRect();
  const width = popover.offsetWidth || 320;
  const left = Math.max(8, Math.min(area.left, window.innerWidth - width - 8));
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(area.bottom + 10)}px`;
}

function refreshSettingsPopover(): void {
  for (const option of document.querySelectorAll<HTMLButtonElement>('[data-setting-theme]')) {
    option.setAttribute('aria-checked', option.dataset.settingTheme === settings.theme ? 'true' : 'false');
  }
  for (const option of document.querySelectorAll<HTMLButtonElement>('[data-setting-mode]')) {
    option.setAttribute('aria-checked', option.dataset.settingMode === settings.defaultMode ? 'true' : 'false');
  }
  for (const option of document.querySelectorAll<HTMLButtonElement>('[data-setting-view]')) {
    option.setAttribute('aria-checked', option.dataset.settingView === settings.defaultView ? 'true' : 'false');
  }
  for (const option of document.querySelectorAll<HTMLButtonElement>('[data-setting-reopen]')) {
    option.setAttribute(
      'aria-checked',
      (option.dataset.settingReopen === 'on') === settings.reopenLastFile ? 'true' : 'false',
    );
  }
  const installButton = byId<HTMLButtonElement>('install-app');
  const installStatus = byId('install-status');
  if (installController.isInstalled) {
    installButton.textContent = 'Installed';
    installButton.disabled = true;
    installStatus.textContent = 'Installed as app';
  } else if (installController.canPrompt) {
    installButton.textContent = 'Install App';
    installButton.disabled = false;
    installStatus.textContent = 'Ready to install';
  } else {
    installButton.textContent = 'Install App';
    installButton.disabled = false;
    installStatus.textContent = 'Web App';
  }
}

function positionSettingsPopover(): void {
  const anchor = settingsButton.getBoundingClientRect();
  const width = settingsPopover.offsetWidth || 320;
  const height = settingsPopover.offsetHeight || 320;
  const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8));
  const top = Math.max(8, anchor.top - height - 10);
  settingsPopover.style.left = `${Math.round(left)}px`;
  settingsPopover.style.top = `${Math.round(top)}px`;
}

// ── Drag & drop ───────────────────────────────────────────────────────────────

let dragDepth = 0;

function isFileDrag(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes('Files') === true;
}

function setupDragAndDrop(): void {
  window.addEventListener(
    'dragenter',
    (event) => {
      if (!isFileDrag(event)) return;
      dragDepth++;
      byId('drop-overlay').hidden = false;
    },
    { capture: true },
  );
  window.addEventListener(
    'dragover',
    (event) => {
      if (isFileDrag(event)) event.preventDefault();
    },
    { capture: true },
  );
  window.addEventListener(
    'dragleave',
    () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) byId('drop-overlay').hidden = true;
    },
    { capture: true },
  );
  // Capture-phase drop: CodeMirror's own drop handling must not insert the file as text.
  window.addEventListener(
    'drop',
    (event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      dragDepth = 0;
      byId('drop-overlay').hidden = true;
      const item = event.dataTransfer?.items[0];
      if (!item) return;
      const file = item.getAsFile();
      const handlePromise = supportsFileAccess ? (item.getAsFileSystemHandle?.() ?? Promise.resolve(null)) : Promise.resolve(null);
      void openDropped(file, handlePromise);
    },
    { capture: true },
  );
}

async function openDropped(file: File | null, handlePromise: Promise<FileSystemHandle | null>): Promise<void> {
  const handle = await handlePromise.catch(() => null);
  if (isDirectoryHandle(handle)) {
    await openFolder(handle);
    return;
  }
  if (!file) return;
  if (!isMarkdownName(file.name)) {
    notify(`“${file.name}” isn’t a Markdown or text file`);
    return;
  }
  if (isFileHandle(handle)) await openHandle(handle);
  else await importAsDraft(file);
}

// ── Wiring ────────────────────────────────────────────────────────────────────

function setupChrome(): void {
  for (const option of document.querySelectorAll<HTMLButtonElement>('.pill-option')) {
    option.addEventListener('click', () => setMode(option.dataset.mode as Mode));
  }
  for (const option of document.querySelectorAll<HTMLButtonElement>('.view-option')) {
    option.addEventListener('click', () => setView(option.dataset.view as View));
  }

  popover.addEventListener('toggle', (event: ToggleEvent) => {
    if (event.newState !== 'open') return;
    showRenameHint('');
    refreshPopover();
    positionPopover();
  });

  byId('rename-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void renameTo(byId<HTMLInputElement>('rename-input').value);
  });
  byId('change-location').addEventListener('click', () => {
    popover.hidePopover();
    void changeLocation();
  });
  byId('close-file').addEventListener('click', () => {
    popover.hidePopover();
    void closeFile();
  });
  byId('new-draft').addEventListener('click', () => {
    popover.hidePopover();
    void newDraft();
  });
  byId('export-file').addEventListener('click', () => {
    popover.hidePopover();
    void exportFile();
  });
  byId('import-file').addEventListener('click', () => {
    const pending = importFile();
    popover.hidePopover();
    void pending;
  });
  byId('open-folder').hidden = !supportsFolderAccess;
  byId('drop-folder-hint').hidden = !supportsFolderAccess;
  byId('open-folder').addEventListener('click', () => {
    const pending = chooseFolder();
    popover.hidePopover();
    void pending;
  });
  byId('new-folder-file').addEventListener('click', () => {
    const pending = newFolderFile();
    popover.hidePopover();
    void pending;
  });
  byId('close-folder').addEventListener('click', () => closeFolder());
  byId('folder-allow').addEventListener('click', () => {
    void allowFolderAccess();
  });
  byId('clear-browser').addEventListener('click', () => {
    popover.hidePopover();
    void clearBrowser();
  });
  byId('delete-draft').addEventListener('click', () => {
    popover.hidePopover();
    if (doc.kind === 'draft') void deleteDraft(doc.id);
  });

  settingsPopover.addEventListener('toggle', (event: ToggleEvent) => {
    if (event.newState !== 'open') return;
    refreshSettingsPopover();
    positionSettingsPopover();
  });
  for (const option of document.querySelectorAll<HTMLButtonElement>('[data-setting-theme]')) {
    option.addEventListener('click', () => {
      settings.theme = option.dataset.settingTheme as ThemePreference;
      applyTheme();
    });
  }
  for (const option of document.querySelectorAll<HTMLButtonElement>('[data-setting-mode]')) {
    option.addEventListener('click', () => {
      settings.defaultMode = option.dataset.settingMode as DefaultModePreference;
      saveSettings(localStorage, settings);
      currentMode = resolveModeForContent(editor.text, settings.defaultMode);
      applyMode();
      refreshSettingsPopover();
    });
  }
  for (const option of document.querySelectorAll<HTMLButtonElement>('[data-setting-view]')) {
    option.addEventListener('click', () => {
      settings.defaultView = option.dataset.settingView as View;
      saveSettings(localStorage, settings);
      currentView = settings.defaultView;
      applyMode();
      refreshSettingsPopover();
    });
  }
  for (const option of document.querySelectorAll<HTMLButtonElement>('[data-setting-reopen]')) {
    option.addEventListener('click', () => {
      settings.reopenLastFile = option.dataset.settingReopen === 'on';
      if (settings.reopenLastFile) saveReopenDismissed(localStorage, false);
      saveSettings(localStorage, settings);
      refreshSettingsPopover();
    });
  }
  byId('install-app').addEventListener('click', () => {
    installBanner.hidden = true;
    const resultPromise = installController.promptInstall();
    settingsPopover.hidePopover();
    void resultPromise.then((outcome) => {
      if (outcome === 'unavailable') {
        notify(
          installController.isInstalled
            ? 'DraftPane is already installed as an app'
            : 'Use your browser’s “Install” or “Add to Home Screen” menu to install DraftPane',
        );
      }
    });
  });
  byId('install-accept').addEventListener('click', () => {
    installBanner.hidden = true;
    void installController.promptInstall();
  });
  byId('install-dismiss').addEventListener('click', () => {
    installBanner.hidden = true;
    installController.dismissPrompt();
  });

  window.addEventListener(
    'keydown',
    (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === 's') {
        event.preventDefault();
        saveNow();
      } else if (key === 'e') {
        event.preventDefault();
        toggleMode();
      } else if (key === 'a' && !(event.target instanceof HTMLInputElement) && !byId<HTMLDialogElement>('confirm-dialog').open) {
        // Select the document only, never the surrounding chrome.
        event.preventDefault();
        if (preview.hidden) editor.selectAll();
        else window.getSelection()?.selectAllChildren(preview);
      }
    },
    { capture: true },
  );

  // Find shortcuts work wherever focus is. In the rendered preview (Read + Formatted) they
  // search the page, find only: the replace shortcut opens find there.
  const mac = MOD_KEY === '⌘';
  window.addEventListener(
    'keydown',
    (event) => {
      if (byId<HTMLDialogElement>('confirm-dialog').open) return;
      const shortcut = findShortcut(event, mac);
      if (!shortcut) return;
      event.preventDefault();
      if (!preview.hidden) {
        if (shortcut === 'next' || shortcut === 'previous') previewFind.step(shortcut === 'next' ? 1 : -1);
        else previewFind.open();
      } else if (shortcut === 'find') editor.openFind();
      else if (shortcut === 'replace') editor.openFind(true);
      else editor.findStep(shortcut === 'next' ? 1 : -1);
    },
    { capture: true },
  );

  window.addEventListener('beforeunload', (event) => {
    if (clearingBrowser) return;
    if (doc.kind === 'draft') {
      flushDraft();
      return;
    }
    saveDiskSoon.cancel();
    if (fileDirty()) {
      event.preventDefault();
      void saveDisk();
    }
  });

  window.addEventListener('pagehide', () => {
    if (clearingBrowser) return;
    if (doc.kind === 'draft') flushDraft();
  });

  // Fallback external-change check when FileSystemObserver is unavailable (or failed to start).
  window.addEventListener('focus', () => {
    if (!watcherActive) void checkExternal();
  });
  document.addEventListener('visibilitychange', () => {
    if (!watcherActive && document.visibilityState === 'visible') void checkExternal();
  });

  window.addEventListener('resize', () => updateEditorWidth());
  void document.fonts.ready.then(() => updateEditorWidth());
  document.fonts.addEventListener('loadingdone', () => updateEditorWidth());

  setupDragAndDrop();
}

async function restoreFileFromLastSession(): Promise<void> {
  if (!supportsFileAccess || launchedFromFile || !settings.reopenLastFile) return;
  const remembered = await recallFile();
  if (!remembered || launchedFromFile || !settings.reopenLastFile) return;
  const { handle, name } = remembered;
  if (!isMarkdownName(handle.name)) {
    await forgetFile();
    notify(`“${handle.name}” isn’t a Markdown or text file`);
    return;
  }
  const permitted = await ensureWritePermission(handle, false);
  if (launchedFromFile) return;
  if (permitted) {
    await openHandle(handle, name);
    return;
  }
  if (loadReopenDismissed(localStorage)) return;
  notify(
    `“${name}” was open — the browser needs permission to reopen it`,
    {
      label: 'Reopen',
      run: async () => {
        if (await ensureWritePermission(handle, true)) await openHandle(handle, name);
      },
    },
    { onDismiss: () => saveReopenDismissed(localStorage, true) },
  );
}

async function restoreFolderFromLastSession(): Promise<void> {
  if (!supportsFolderAccess) return;
  const handle = await recallFolder();
  if (!handle || folder) return;
  const permitted = await ensureWritePermission(handle, false);
  if (folder) return;
  folder = { handle, files: null, truncated: false, currentPath: null, expanded: new Set(), needsPermission: !permitted };
  if (popover.matches(':popover-open')) refreshPopover();
}

applyTheme();
setupChrome();
installController.register();
editor.load(store.read(doc.id));
afterLoad();
setupLaunchQueue(async (handle) => {
  launchedFromFile = true;
  await openHandle(handle);
});
void restoreFileFromLastSession();
void restoreFolderFromLastSession();
