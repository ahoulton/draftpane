// Tree layout for an open folder's file listing: ordering, collapsed folders, and the rows
// the File menu draws. Pure functions over `/`-separated paths, so they stay testable.

const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Folder-viewer order for `/`-separated file paths: in every folder, its subfolders first, then its files. */
export function compareTreePaths(a: string, b: string): number {
  const aParts = a.split('/');
  const bParts = b.split('/');
  for (let i = 0; ; i++) {
    const aPart = aParts[i]!;
    const bPart = bParts[i]!;
    const aIsFile = i === aParts.length - 1;
    const bIsFile = i === bParts.length - 1;
    if (aIsFile !== bIsFile) return aIsFile ? 1 : -1;
    // Names equal to the collator (e.g. `Notes` / `notes` on case-sensitive disks) still need a
    // strict order, or one folder's files would interleave with the other's.
    const order = nameOrder.compare(aPart, bPart) || (aPart < bPart ? -1 : aPart > bPart ? 1 : 0);
    if (order !== 0 || aIsFile) return order;
  }
}

/** Every folder containing `path`, outermost first: `a/b/c.md` → `a`, `a/b`. */
export function ancestorFolders(path: string): string[] {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

export interface FolderRow {
  kind: 'folder';
  /** `/`-separated path of the folder, the key in the expanded set. */
  path: string;
  name: string;
  depth: number;
  expanded: boolean;
}

export interface FileRow<T> {
  kind: 'file';
  entry: T;
  name: string;
  depth: number;
}

/**
 * Visible rows for `files` (already in `compareTreePaths` order): a heading for each folder,
 * then its contents while it is in `expanded`. Contents of collapsed folders are left out.
 */
export function folderRows<T extends { path: string }>(
  files: readonly T[],
  expanded: ReadonlySet<string>,
): (FolderRow | FileRow<T>)[] {
  const rows: (FolderRow | FileRow<T>)[] = [];
  let previous: string[] = [];
  for (const entry of files) {
    const folders = ancestorFolders(entry.path);
    // Headings are due for the folders this file enters that the previous file was not in.
    let shared = 0;
    while (shared < folders.length && folders[shared] === previous[shared]) shared++;
    previous = folders;
    // Only folders whose ancestors are all expanded are visible.
    let visible = 0;
    while (visible < folders.length && expanded.has(folders[visible]!)) visible++;
    for (let depth = shared; depth < folders.length && depth <= visible; depth++) {
      const path = folders[depth]!;
      rows.push({ kind: 'folder', path, name: path.slice(path.lastIndexOf('/') + 1), depth, expanded: expanded.has(path) });
    }
    if (visible === folders.length) {
      rows.push({ kind: 'file', entry, name: entry.path.slice(entry.path.lastIndexOf('/') + 1), depth: folders.length });
    }
  }
  return rows;
}

/** Case-insensitive substring match; a blank query matches everything. */
export function matchesQuery(text: string, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return needle === '' || text.toLocaleLowerCase().includes(needle);
}

/**
 * The files whose path matches `query` (so a folder name matches everything inside it), plus
 * the folders to expand so every match shows: all of their ancestors.
 */
export function filterFolder<T extends { path: string }>(
  files: readonly T[],
  query: string,
): { files: T[]; expanded: Set<string> } {
  const matches = files.filter((entry) => matchesQuery(entry.path, query));
  const expanded = new Set(matches.flatMap((entry) => ancestorFolders(entry.path)));
  return { files: matches, expanded };
}
