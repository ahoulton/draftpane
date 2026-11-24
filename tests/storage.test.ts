import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DRAFT_NAME,
  DraftStore,
  clearBrowserData,
  loadSettings,
  nextUntitledName,
  saveSettings,
  storageBytes,
} from '../src/storage';

function freshStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

describe('DraftStore', () => {
  let storage: Storage;
  let store: DraftStore;

  beforeEach(() => {
    storage = freshStorage();
    store = new DraftStore(storage);
  });

  it('creates at least one draft on empty storage', () => {
    expect(store.list().length).toBeGreaterThanOrEqual(1);
    expect(store.list()[0]!.name).toBe(DEFAULT_DRAFT_NAME);
  });

  it('writes and reads draft content, updating recency order', () => {
    vi.useFakeTimers();
    try {
      const first = store.active;
      store.write(first.id, 'hello world');
      vi.setSystemTime(Date.now() + 1000);
      const second = store.create();
      vi.setSystemTime(Date.now() + 1000);
      store.write(second.id, 'newer');
      expect(store.read(second.id)).toBe('newer');
      expect(store.list()[0]!.id).toBe(second.id);
      expect(store.read(first.id)).toBe('hello world');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps activeId pointing at an existing draft after removal', () => {
    const a = store.active;
    const b = store.create();
    store.write(b.id, 'keep me');
    store.remove(a.id);
    expect(store.active.id).toBe(b.id);
  });

  it('falls back to a fresh draft when the last draft is removed', () => {
    const only = store.active;
    store.remove(only.id);
    expect(store.list().length).toBe(1);
    expect(store.active.id).not.toBe(only.id);
  });

  it('switches the active draft via activate', () => {
    const a = store.active;
    const b = store.create();
    store.activate(a.id);
    expect(store.active.id).toBe(a.id);
    expect(() => store.activate('missing')).toThrow();
    expect(store.active.id).not.toBe(b.id);
  });

  it('renames a draft', () => {
    const a = store.active;
    store.rename(a.id, 'chapter-1.md');
    expect(store.active.name).toBe('chapter-1.md');
  });

  it('rebuilds a valid index from corrupted JSON', () => {
    storage.setItem('draftpane:drafts', '{not json');
    const recovered = new DraftStore(storage);
    expect(recovered.list().length).toBeGreaterThanOrEqual(1);
  });

  it('recovers drafts when activeId points at a missing entry', () => {
    const a = store.active;
    const b = store.create();
    store.write(b.id, 'second');
    const raw = JSON.parse(storage.getItem('draftpane:drafts')!);
    raw.activeId = 'ghost';
    storage.setItem('draftpane:drafts', JSON.stringify(raw));
    const recovered = new DraftStore(storage);
    expect(recovered.active.id).not.toBe('ghost');
    expect(recovered.list().length).toBe(2);
  });
});

describe('nextUntitledName', () => {
  it('returns the default name when it is free', () => {
    expect(nextUntitledName(['other.md'])).toBe(DEFAULT_DRAFT_NAME);
  });

  it('increments when untitled names are taken', () => {
    expect(nextUntitledName([DEFAULT_DRAFT_NAME, 'untitled-2.md'])).toBe('untitled-3.md');
  });
});

describe('settings', () => {
  it('round-trips through storage', () => {
    const storage = freshStorage();
    saveSettings(storage, { theme: 'dark', mode: 'read', view: 'raw' });
    expect(loadSettings(storage)).toEqual({ theme: 'dark', mode: 'read', view: 'raw' });
  });

  it('falls back to defaults on invalid values, keeping valid ones', () => {
    const storage = freshStorage();
    storage.setItem('draftpane:settings', JSON.stringify({ theme: 'blue', mode: 'split', view: 'raw' }));
    expect(loadSettings(storage)).toEqual({ theme: 'system', mode: 'write', view: 'raw' });
  });
});

describe('clearBrowserData / storageBytes', () => {
  it('removes only draftpane keys', () => {
    const storage = freshStorage();
    const store = new DraftStore(storage);
    store.write(store.active.id, 'content');
    storage.setItem('other-app:data', 'keep');
    clearBrowserData(storage);
    expect(storage.getItem('other-app:data')).toBe('keep');
    expect(storage.getItem('draftpane:drafts')).toBeNull();
    expect(storageBytes(storage)).toBe(0);
  });

  it('counts UTF-16 bytes of draftpane keys and values', () => {
    const storage = freshStorage();
    new DraftStore(storage);
    expect(storageBytes(storage)).toBeGreaterThan(0);
  });
});
