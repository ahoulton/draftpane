import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCEPT,
  chooseFileFallback,
  createUntitledFile,
  filenameProblem,
  listMarkdownFiles,
  pickFileToOpen,
  setupLaunchQueue,
} from '../src/files';

function setUserAgent(userAgent: string): void {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
}

function attachFiles(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, 'files', {
    value: files,
    configurable: true,
  });
}

describe('pickFileToOpen', () => {
  const originalShowOpenFilePicker = window.showOpenFilePicker;

  afterEach(() => {
    window.showOpenFilePicker = originalShowOpenFilePicker;
    vi.restoreAllMocks();
  });

  it('allows the "All files" option so OS pickers without text/markdown MIME can open .md files', async () => {
    const fakeHandle = { kind: 'file', name: 'notes.md' } as FileSystemFileHandle;
    const showOpenFilePicker = vi.fn().mockResolvedValue([fakeHandle]);
    window.showOpenFilePicker = showOpenFilePicker;

    const result = await pickFileToOpen();

    expect(result).toBe(fakeHandle);
    expect(showOpenFilePicker).toHaveBeenCalledWith(
      expect.objectContaining({ excludeAcceptAllOption: false }),
    );
  });

  it('resolves null when the picker throws AbortError', async () => {
    window.showOpenFilePicker = vi.fn().mockRejectedValue(new DOMException('Cancelled', 'AbortError'));

    await expect(pickFileToOpen()).resolves.toBeNull();
  });
});

describe('chooseFileFallback', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/135.0.0.0 Safari/537.36');
  });

  afterEach(() => {
    // Ensure any pending fallback from a test is settled and cleaned up.
    const active = document.body.querySelector('input[type="file"]');
    active?.dispatchEvent(new Event('cancel'));
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('appends a hidden input to document.body before clicking and removes it after change resolves the File', async () => {
    let clickedConnected = false;
    let clickedParent: HTMLElement | null = null;
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      clickedConnected = this.isConnected;
      clickedParent = this.parentElement;
    });

    const pending = chooseFileFallback();
    const input = document.body.querySelector<HTMLInputElement>('input[type="file"]');

    expect(input).not.toBeNull();
    expect(clickedConnected).toBe(true);
    expect(clickedParent).toBe(document.body);
    expect(input!.hidden).toBe(true);
    expect(input!.style.display).toBe('none');

    const chosen = new File(['# Hello'], 'hello.md', { type: 'text/markdown' });
    attachFiles(input!, [chosen]);
    input!.dispatchEvent(new Event('change'));

    await expect(pending).resolves.toBe(chosen);
    expect(input!.isConnected).toBe(false);
    expect(document.body.querySelector('input[type="file"]')).toBeNull();
  });

  it('resolves null and removes the input on cancel', async () => {
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);

    const pending = chooseFileFallback();
    const input = document.body.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();

    input!.dispatchEvent(new Event('cancel'));

    await expect(pending).resolves.toBeNull();
    expect(input!.isConnected).toBe(false);
    expect(document.body.querySelector('input[type="file"]')).toBeNull();
  });

  it('omits accept on Android userAgent and sets accept = ACCEPT on desktop userAgent', async () => {
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);

    setUserAgent(
      'Mozilla/5.0 (Linux; Android 16; MagicOS 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36',
    );
    const androidPromise = chooseFileFallback();
    const androidInput = document.body.querySelector<HTMLInputElement>('input[type="file"]');
    expect(androidInput).not.toBeNull();
    expect(androidInput!.hasAttribute('accept')).toBe(false);
    expect(androidInput!.accept).toBe('');
    androidInput!.dispatchEvent(new Event('cancel'));
    await expect(androidPromise).resolves.toBeNull();

    setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
    );
    const desktopPromise = chooseFileFallback();
    const desktopInput = document.body.querySelector<HTMLInputElement>('input[type="file"]');
    expect(desktopInput).not.toBeNull();
    expect(desktopInput!.getAttribute('accept')).toBe(ACCEPT);
    expect(desktopInput!.accept).toBe(ACCEPT);
    desktopInput!.dispatchEvent(new Event('cancel'));
    await expect(desktopPromise).resolves.toBeNull();
  });

  it('settles a prior pending call to null and cleans up its input when invoked again before settling', async () => {
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);

    const firstPromise = chooseFileFallback();
    const firstInput = document.body.querySelector<HTMLInputElement>('input[type="file"]');
    expect(firstInput).not.toBeNull();

    const secondPromise = chooseFileFallback();
    const inputs = document.body.querySelectorAll<HTMLInputElement>('input[type="file"]');
    expect(inputs).toHaveLength(1);
    const secondInput = inputs[0]!;
    expect(secondInput).not.toBe(firstInput);
    expect(firstInput!.isConnected).toBe(false);
    await expect(firstPromise).resolves.toBeNull();

    // Late events on the superseded input must not resolve or disturb the active picker.
    const staleFile = new File(['stale'], 'stale.md', { type: 'text/markdown' });
    attachFiles(firstInput!, [staleFile]);
    firstInput!.dispatchEvent(new Event('change'));
    expect(secondInput.isConnected).toBe(true);

    const chosen = new File(['fresh'], 'fresh.md', { type: 'text/markdown' });
    attachFiles(secondInput, [chosen]);
    secondInput.dispatchEvent(new Event('change'));

    await expect(secondPromise).resolves.toBe(chosen);
    expect(secondInput.isConnected).toBe(false);
    expect(document.body.querySelector('input[type="file"]')).toBeNull();
  });
});

describe('setupLaunchQueue', () => {
  const originalLaunchQueue = window.launchQueue;

  afterEach(() => {
    window.launchQueue = originalLaunchQueue;
    vi.restoreAllMocks();
  });

  it('returns false when launchQueue is unavailable', () => {
    delete window.launchQueue;
    expect(setupLaunchQueue(vi.fn())).toBe(false);
  });

  it('registers a consumer and forwards the launched file handle', () => {
    let consumer: ((params: LaunchParams) => void | Promise<void>) | undefined;
    window.launchQueue = {
      setConsumer: (fn) => {
        consumer = fn;
      },
    };
    const onLaunchFile = vi.fn();

    expect(setupLaunchQueue(onLaunchFile)).toBe(true);
    expect(consumer).toBeDefined();

    const dirHandle = { kind: 'directory', name: 'notes' } as FileSystemHandle;
    const fileHandle = { kind: 'file', name: 'readme.md' } as FileSystemFileHandle;
    consumer!({ files: [dirHandle, fileHandle] });
    expect(onLaunchFile).toHaveBeenCalledTimes(1);
    expect(onLaunchFile).toHaveBeenCalledWith(fileHandle);

    consumer!({ files: [] });
    expect(onLaunchFile).toHaveBeenCalledTimes(1);
  });
});

type FakeTree = { [name: string]: FakeTree | string };

/** In-memory stand-in for a FileSystemDirectoryHandle; string leaves are files. */
function fakeFolder(name: string, tree: FakeTree): FileSystemDirectoryHandle {
  const children = (): (FileSystemDirectoryHandle | FileSystemFileHandle)[] =>
    Object.entries(tree).map(([child, value]) =>
      typeof value === 'string'
        ? ({ kind: 'file', name: child } as FileSystemFileHandle)
        : fakeFolder(child, value),
    );
  return {
    kind: 'directory',
    name,
    async *values() {
      yield* children();
    },
    async *keys() {
      yield* Object.keys(tree);
    },
    async getFileHandle(file: string, options?: { create?: boolean }) {
      if (!(file in tree) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      tree[file] ??= '';
      return { kind: 'file', name: file } as FileSystemFileHandle;
    },
  } as unknown as FileSystemDirectoryHandle;
}

describe('listMarkdownFiles', () => {
  it('lists Markdown files in tree order, skipping hidden entries, node_modules and other files', async () => {
    const folder = fakeFolder('notes', {
      'b.md': '',
      'image.png': '',
      '.draft.md': '',
      '.git': { 'HEAD.md': '' },
      node_modules: { 'pkg.md': '' },
      'chapter 10': { 'end.markdown': '' },
      'chapter 2': { 'start.txt': '', deep: { 'A.md': '' } },
    });
    const { files, truncated } = await listMarkdownFiles(folder);
    expect(files.map((f) => f.path)).toEqual([
      'chapter 2/deep/A.md',
      'chapter 2/start.txt',
      'chapter 10/end.markdown',
      'b.md',
    ]);
    expect(files.at(-1)!.handle.name).toBe('b.md');
    expect(truncated).toBe(false);
  });

  it("lists each folder's subfolders before its files, keeping every folder together", async () => {
    const folder = fakeFolder('notes', {
      'z.md': '',
      a: { 'z.md': '', b: { 'x.md': '' }, 'a.md': '' },
      'a-b': { 'y.md': '' },
      Notes: { 'n.md': '' },
      notes: { 'm.md': '', 'o.md': '' },
    });
    const { files } = await listMarkdownFiles(folder);
    expect(files.map((f) => f.path)).toEqual([
      'a/b/x.md',
      'a/a.md',
      'a/z.md',
      'a-b/y.md',
      'Notes/n.md',
      'notes/m.md',
      'notes/o.md',
      'z.md',
    ]);
  });

  it('keeps the shallowest files and reports truncation past the limit', async () => {
    const folder = fakeFolder('notes', { sub: { 'deep.md': '' }, 'a.md': '', 'b.md': '' });
    const { files, truncated } = await listMarkdownFiles(folder, 2);
    expect(files.map((f) => f.path)).toEqual(['a.md', 'b.md']);
    expect(truncated).toBe(true);
  });

  it('does not report truncation when the folder holds exactly the limit', async () => {
    const { truncated } = await listMarkdownFiles(fakeFolder('notes', { 'a.md': '', 'b.md': '' }), 2);
    expect(truncated).toBe(false);
  });
});

describe('createUntitledFile', () => {
  it('creates the first untitled name that is free regardless of case', async () => {
    const tree: FakeTree = { 'Untitled.md': '', 'untitled-2.md': '' };
    const handle = await createUntitledFile(fakeFolder('notes', tree));
    expect(handle.name).toBe('untitled-3.md');
    expect(Object.keys(tree)).toContain('untitled-3.md');
  });
});

describe('filenameProblem', () => {
  it('accepts ordinary names', () => {
    expect(filenameProblem('notes (draft) #2.md')).toBeNull();
  });

  it('refuses empty names and characters disks reject', () => {
    expect(filenameProblem('')).toBe('Name can’t be empty');
    for (const name of ['a/b.md', 'a\\b.md', 'a:b.md', 'a?.md', 'a*.md', 'a"b.md', 'a<b>.md', 'a|b.md']) {
      expect(filenameProblem(name)).toMatch(/can’t contain/);
    }
  });
});
