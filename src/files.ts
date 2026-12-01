// File System Access helpers. Everything except download/fallback picking is Chromium-only;
// callers branch on `supportsFileAccess`.

export const supportsFileAccess = 'showOpenFilePicker' in window && 'showSaveFilePicker' in window;
export const ACCEPT = '.md,.markdown,.txt';

const PICKER_TYPES: FilePickerAcceptType[] = [
  { description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown'], 'text/plain': ['.txt'] } },
];
const PICKER_ID = 'draftpane';

export function isMarkdownName(name: string): boolean {
  return /\.(md|markdown|txt)$/i.test(name);
}

export function isFileHandle(handle: FileSystemHandle | null | undefined): handle is FileSystemFileHandle {
  return handle?.kind === 'file';
}

export function setupLaunchQueue(onLaunchFile: (handle: FileSystemFileHandle) => void | Promise<void>): boolean {
  if (!window.launchQueue) return false;
  window.launchQueue.setConsumer((launchParams) => {
    const handle = launchParams.files.find(isFileHandle);
    if (handle) void onLaunchFile(handle);
  });
  return true;
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** Resolves null when the user cancels the picker. */
export async function pickFileToOpen(): Promise<FileSystemFileHandle | null> {
  try {
    const [handle] = await window.showOpenFilePicker!({ types: PICKER_TYPES, excludeAcceptAllOption: false, id: PICKER_ID });
    return handle ?? null;
  } catch (error) {
    if (isAbort(error)) return null;
    throw error;
  }
}

/** Resolves null when the user cancels the picker. */
export async function pickSaveTarget(suggestedName: string): Promise<FileSystemFileHandle | null> {
  try {
    return await window.showSaveFilePicker!({ types: PICKER_TYPES, suggestedName, id: PICKER_ID });
  } catch (error) {
    if (isAbort(error)) return null;
    throw error;
  }
}

/**
 * Checks read/write permission and, when `request` is set, asks for it. Asking only works
 * during a user gesture; outside one the browser rejects and this resolves false.
 */
export async function ensureWritePermission(handle: FileSystemHandle, request = true): Promise<boolean> {
  const descriptor = { mode: 'readwrite' } as const;
  if (!handle.queryPermission) return true;
  if ((await handle.queryPermission(descriptor)) === 'granted') return true;
  if (!request || !handle.requestPermission) return false;
  try {
    return (await handle.requestPermission(descriptor)) === 'granted';
  } catch {
    return false;
  }
}

/** Writes the whole file and returns its new `lastModified`. */
export async function writeText(handle: FileSystemFileHandle, text: string): Promise<number> {
  if (!(await ensureWritePermission(handle))) throw new DOMException('Write permission not granted', 'NotAllowedError');
  const writable = await handle.createWritable();
  try {
    await writable.write(text);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
  return (await handle.getFile()).lastModified;
}

export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

let pendingFallback: { input: HTMLInputElement; cancel: () => void } | null = null;

/** `<input type="file">` fallback for browsers without File System Access. Resolves null on cancel. */
export function chooseFileFallback(): Promise<File | null> {
  pendingFallback?.cancel();

  const { promise, resolve, reject } = Promise.withResolvers<File | null>();
  const input = document.createElement('input');
  input.type = 'file';
  input.hidden = true;
  input.style.display = 'none';
  if (!/Android/i.test(navigator.userAgent)) {
    input.accept = ACCEPT;
  }

  let settled = false;
  const cleanup = (): void => {
    input.removeEventListener('change', onChange);
    input.removeEventListener('cancel', onCancel);
    input.remove();
    if (pendingFallback?.input === input) {
      pendingFallback = null;
    }
  };

  const finish = (file: File | null): void => {
    if (settled) return;
    settled = true;
    cleanup();
    resolve(file);
  };

  const onChange = (): void => {
    finish(input.files?.[0] ?? null);
  };

  const onCancel = (): void => {
    finish(null);
  };

  input.addEventListener('change', onChange);
  input.addEventListener('cancel', onCancel);

  pendingFallback = { input, cancel: () => finish(null) };
  document.body.append(input);
  try {
    input.click();
  } catch (error) {
    if (!settled) {
      settled = true;
      cleanup();
      reject(error);
    }
  }
  return promise;
}

// The open file handle is kept in IndexedDB (handles are structured-cloneable, not JSON) so it
// can be reopened after a reload once permission is re-verified.

export interface RememberedFile {
  handle: FileSystemFileHandle;
  /** Display name; differs from `handle.name` after a DraftPane-only rename. */
  name: string;
}

const DB_NAME = 'draftpane';
const DB_STORE = 'handles';
const ACTIVE_FILE_KEY = 'active-file';

function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const open = indexedDB.open(DB_NAME, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(DB_STORE);
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result;
    const transaction = db.transaction(DB_STORE, mode);
    const request = run(transaction.objectStore(DB_STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => db.close();
  };
  return promise;
}

export async function rememberFile(file: RememberedFile): Promise<void> {
  await withStore('readwrite', (store) => store.put(file, ACTIVE_FILE_KEY)).catch(() => undefined);
}

export async function forgetFile(): Promise<void> {
  await withStore('readwrite', (store) => store.delete(ACTIVE_FILE_KEY)).catch(() => undefined);
}

export async function recallFile(): Promise<RememberedFile | null> {
  const stored = await withStore<RememberedFile | undefined>('readonly', (store) => store.get(ACTIVE_FILE_KEY)).catch(
    () => undefined,
  );
  return stored && isFileHandle(stored.handle) ? stored : null;
}
