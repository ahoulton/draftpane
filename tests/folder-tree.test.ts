import { describe, expect, it } from 'vitest';
import { ancestorFolders, compareTreePaths, filterFolder, folderRows, matchesQuery } from '../src/folder-tree';

const PATHS = [
  'README.md',
  'journal/2026-12-01.md',
  'journal/archive/2025-summary.md',
  'projects/draftpane/roadmap.md',
  'projects/ideas.md',
].sort(compareTreePaths);

const entries = PATHS.map((path) => ({ path }));

/** Rows as `<depth><kind marker><name>` strings: `▾`/`▸` expanded/collapsed folder, `·` file. */
function outline(expanded: Iterable<string>): string[] {
  return folderRows(entries, new Set(expanded)).map((row) => {
    const marker = row.kind === 'file' ? '·' : row.expanded ? '▾' : '▸';
    return `${row.depth}${marker}${row.name}`;
  });
}

describe('folderRows', () => {
  it('shows only top-level folders, then top-level files, when everything is collapsed', () => {
    expect(outline([])).toEqual(['0▸journal', '0▸projects', '0·README.md']);
  });

  it('lists an expanded folder’s subfolders before its files, nested by depth', () => {
    expect(outline(['journal', 'journal/archive', 'projects', 'projects/draftpane'])).toEqual([
      '0▾journal',
      '1▾archive',
      '2·2025-summary.md',
      '1·2026-12-01.md',
      '0▾projects',
      '1▾draftpane',
      '2·roadmap.md',
      '1·ideas.md',
      '0·README.md',
    ]);
  });

  it('hides everything inside a collapsed folder, even subfolders that are still marked expanded', () => {
    expect(outline(['journal/archive', 'projects', 'projects/draftpane'])).toEqual([
      '0▸journal',
      '0▾projects',
      '1▾draftpane',
      '2·roadmap.md',
      '1·ideas.md',
      '0·README.md',
    ]);
  });

  it('keeps the file entry on file rows', () => {
    const rows = folderRows(entries, new Set(['projects']));
    const file = rows.find((row) => row.kind === 'file' && row.name === 'ideas.md');
    expect(file).toMatchObject({ kind: 'file', entry: { path: 'projects/ideas.md' }, depth: 1 });
  });
});

describe('ancestorFolders', () => {
  it('lists the folders that must be expanded to reveal a file', () => {
    expect(ancestorFolders('projects/draftpane/roadmap.md')).toEqual(['projects', 'projects/draftpane']);
    expect(ancestorFolders('README.md')).toEqual([]);
  });
});

describe('filterFolder', () => {
  it('keeps matching files with every folder above them expanded', () => {
    const { files, expanded } = filterFolder(entries, 'ROAD');
    expect(files.map((f) => f.path)).toEqual(['projects/draftpane/roadmap.md']);
    expect(folderRows(files, expanded).map((row) => `${row.depth}${row.name}`)).toEqual([
      '0projects',
      '1draftpane',
      '2roadmap.md',
    ]);
  });

  it('matches folder names, keeping everything inside the folder', () => {
    const { files } = filterFolder(entries, 'journal');
    expect(files.map((f) => f.path)).toEqual(['journal/archive/2025-summary.md', 'journal/2026-12-01.md']);
  });

  it('keeps everything for a blank query and nothing when nothing matches', () => {
    expect(filterFolder(entries, '  ').files).toHaveLength(entries.length);
    expect(filterFolder(entries, 'nope').files).toEqual([]);
  });
});

describe('matchesQuery', () => {
  it('matches case-insensitive substrings, ignoring surrounding spaces', () => {
    expect(matchesQuery('Chapter One.md', ' chapter ')).toBe(true);
    expect(matchesQuery('Chapter One.md', 'two')).toBe(false);
    expect(matchesQuery('anything', '')).toBe(true);
  });
});
