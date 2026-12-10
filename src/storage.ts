import { decodeDraft, encodeDraft } from './draft-codec';

export interface DraftMeta {
  readonly id: string;
  name: string;
  updatedAt: number;
}

interface DraftIndex {
  activeId: string;
  drafts: DraftMeta[];
}

export type ThemePreference = 'system' | 'light' | 'dark';
export type Mode = 'read' | 'write';
export type DefaultModePreference = 'auto' | Mode;
export type View = 'formatted' | 'raw';
export type AppInstallState = 'installed' | 'denied_by_user';

export interface Settings {
  theme: ThemePreference;
  defaultMode: DefaultModePreference;
  defaultView: View;
  /** Reopen the last disk file on launch, prompting when permission lapsed. */
  reopenLastFile: boolean;
}

/** Every DraftPane key starts with this; `index.html` reads the settings key before first paint. */
export const STORAGE_PREFIX = 'draftpane:';
const INDEX_KEY = `${STORAGE_PREFIX}drafts`;
const SETTINGS_KEY = `${STORAGE_PREFIX}settings`;
const APP_INSTALL_KEY = `${STORAGE_PREFIX}app_install`;
const REOPEN_DISMISSED_KEY = `${STORAGE_PREFIX}reopen_dismissed`;
/** Encoded draft body (see `draft-codec.ts`). */
const contentKey = (id: string) => `${STORAGE_PREFIX}body:${id}`;
/** Plain-text draft body written before v0.4.3; migrated to `contentKey` on load. */
const legacyContentKey = (id: string) => `${STORAGE_PREFIX}draft:${id}`;

export const DEFAULT_DRAFT_NAME = 'untitled.md';

export function nextUntitledName(taken: Iterable<string>): string {
  const names = new Set(taken);
  if (!names.has(DEFAULT_DRAFT_NAME)) return DEFAULT_DRAFT_NAME;
  for (let n = 2; ; n++) {
    const candidate = `untitled-${n}.md`;
    if (!names.has(candidate)) return candidate;
  }
}

/**
 * Browser drafts in localStorage: one small index plus one key per draft body, so
 * autosave rewrites only the draft being edited. Bodies are stored compressed via
 * `encodeDraft`. Invariant: at least one draft exists and `activeId` points at one of them.
 */
export class DraftStore {
  private index: DraftIndex;

  constructor(private readonly storage: Storage) {
    this.index = this.readIndex() ?? { activeId: '', drafts: [] };
    this.migrateLegacyBodies();
    if (!this.find(this.index.activeId)) {
      const latest = this.list()[0];
      if (latest) {
        this.index.activeId = latest.id;
        this.persist();
      } else {
        this.create();
      }
    }
  }

  /** Most recently edited first. */
  list(): DraftMeta[] {
    return [...this.index.drafts].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get active(): DraftMeta {
    return this.require(this.index.activeId);
  }

  has(id: string): boolean {
    return this.find(id) !== undefined;
  }

  read(id: string): string {
    const stored = this.storage.getItem(contentKey(id));
    if (stored === null) return this.storage.getItem(legacyContentKey(id)) ?? '';
    try {
      return decodeDraft(stored);
    } catch {
      // Unreadable bodies read as empty, like missing ones.
      return '';
    }
  }

  /** Throws if the browser quota is exceeded. */
  write(id: string, text: string): void {
    const draft = this.require(id);
    this.putBody(id, encodeDraft(text));
    draft.updatedAt = Date.now();
    this.persist();
  }

  /** Creates a draft and makes it active. Throws if the browser quota is exceeded. */
  create(name = nextUntitledName(this.index.drafts.map((d) => d.name)), text = ''): DraftMeta {
    const draft: DraftMeta = { id: crypto.randomUUID(), name, updatedAt: Date.now() };
    this.storage.setItem(contentKey(draft.id), encodeDraft(text));
    this.index.drafts.push(draft);
    this.index.activeId = draft.id;
    this.persist();
    return draft;
  }

  activate(id: string): void {
    this.require(id);
    this.index.activeId = id;
    this.persist();
  }

  rename(id: string, name: string): void {
    this.require(id).name = name;
    this.persist();
  }

  /** Removes a draft; if it was active, the most recent remaining (or a fresh) draft becomes active. */
  remove(id: string): DraftMeta {
    this.storage.removeItem(contentKey(id));
    this.storage.removeItem(legacyContentKey(id));
    this.index.drafts = this.index.drafts.filter((d) => d.id !== id);
    if (this.index.activeId === id) {
      const next = this.list()[0];
      if (!next) return this.create();
      this.index.activeId = next.id;
    }
    this.persist();
    return this.active;
  }

  private find(id: string): DraftMeta | undefined {
    return this.index.drafts.find((d) => d.id === id);
  }

  private require(id: string): DraftMeta {
    const draft = this.find(id);
    if (!draft) throw new Error(`Unknown draft ${id}`);
    return draft;
  }

  private persist(): void {
    this.storage.setItem(INDEX_KEY, JSON.stringify(this.index));
  }

  /** Re-encodes plain-text bodies from older versions; a body that does not fit stays readable as-is. */
  private migrateLegacyBodies(): void {
    for (const { id } of this.index.drafts) {
      const legacy = this.storage.getItem(legacyContentKey(id));
      if (legacy === null) continue;
      try {
        this.putBody(id, encodeDraft(legacy));
      } catch {
        // Quota exceeded: `read` falls back to the legacy key until the next successful write.
      }
    }
  }

  /**
   * Stores an encoded body, replacing any legacy plain-text body. The legacy key is removed
   * first so its space counts toward the new body near the quota; if the write still fails,
   * the legacy body (which fits in the space it just freed) is put back and the error rethrown.
   */
  private putBody(id: string, encoded: string): void {
    const legacy = this.storage.getItem(legacyContentKey(id));
    if (legacy !== null) this.storage.removeItem(legacyContentKey(id));
    try {
      this.storage.setItem(contentKey(id), encoded);
    } catch (error) {
      if (legacy !== null) this.storage.setItem(legacyContentKey(id), legacy);
      throw error;
    }
  }

  private readIndex(): DraftIndex | null {
    const raw = this.storage.getItem(INDEX_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<DraftIndex>;
      if (!Array.isArray(parsed.drafts)) return null;
      const drafts = parsed.drafts
        .filter((d): d is DraftMeta => typeof d?.id === 'string' && typeof d.name === 'string')
        .map((d) => ({ id: d.id, name: d.name, updatedAt: Number(d.updatedAt) || 0 }));
      return { activeId: typeof parsed.activeId === 'string' ? parsed.activeId : '', drafts };
    } catch {
      return null;
    }
  }
}

const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  defaultMode: 'auto',
  defaultView: 'formatted',
  reopenLastFile: true,
};

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

export function loadSettings(storage: Storage): Settings {
  let stored: Partial<Settings> = {};
  try {
    stored = JSON.parse(storage.getItem(SETTINGS_KEY) ?? '{}') as Partial<Settings>;
  } catch {
    // Corrupt settings fall back to defaults.
  }
  return {
    theme: oneOf(stored.theme, ['system', 'light', 'dark'], DEFAULT_SETTINGS.theme),
    defaultMode: oneOf(stored.defaultMode, ['auto', 'read', 'write'], DEFAULT_SETTINGS.defaultMode),
    defaultView: oneOf(
      stored.defaultView ?? (stored as Record<string, unknown>).view,
      ['formatted', 'raw'],
      DEFAULT_SETTINGS.defaultView,
    ),
    reopenLastFile:
      typeof stored.reopenLastFile === 'boolean' ? stored.reopenLastFile : DEFAULT_SETTINGS.reopenLastFile,
  };
}

export function saveSettings(storage: Storage, settings: Settings): void {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Settings are a convenience; a full quota must not break the editor.
  }
}

export function resolveModeForContent(text: string, preference: DefaultModePreference): Mode {
  if (preference === 'auto') {
    return text.trim() === '' ? 'write' : 'read';
  }
  return preference;
}

export function loadAppInstallState(storage: Storage): AppInstallState | null {
  const value = storage.getItem(APP_INSTALL_KEY);
  return value === 'installed' || value === 'denied_by_user' ? value : null;
}

export function saveAppInstallState(storage: Storage, state: AppInstallState): void {
  try {
    storage.setItem(APP_INSTALL_KEY, state);
  } catch {
    // App install state is a convenience; a full quota must not break the editor.
  }
}

/** Whether the user dismissed the launch prompt for the remembered disk file. */
export function loadReopenDismissed(storage: Storage): boolean {
  return storage.getItem(REOPEN_DISMISSED_KEY) === '1';
}

export function saveReopenDismissed(storage: Storage, dismissed: boolean): void {
  try {
    if (dismissed) storage.setItem(REOPEN_DISMISSED_KEY, '1');
    else storage.removeItem(REOPEN_DISMISSED_KEY);
  } catch {
    // Prompt dismissals are a convenience; a full quota must not break the editor.
  }
}

function ownKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
  }
  return keys;
}

/** Removes every DraftPane key; other keys on the origin are left alone. */
export function clearBrowserData(storage: Storage): void {
  for (const key of ownKeys(storage)) storage.removeItem(key);
}

/** Approximate bytes used by DraftPane (localStorage stores UTF-16). */
export function storageBytes(storage: Storage): number {
  return ownKeys(storage).reduce((total, key) => total + (key.length + (storage.getItem(key)?.length ?? 0)) * 2, 0);
}
