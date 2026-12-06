// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderServiceWorker, swCacheName } from '../vite.config';

describe('service worker build', () => {
  it('derives the cache name from the package version', () => {
    expect(swCacheName('1.2.3')).toBe('draftpane-v1.2.3');
  });

  it('injects the cache name into the service worker source', () => {
    const source = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');
    const output = renderServiceWorker(source, 'draftpane-v9.9.9');
    expect(output).toContain(`const CACHE_NAME = "draftpane-v9.9.9";`);
    expect(output).not.toContain('__SW_CACHE_NAME__');
  });

  it('fails loudly when the placeholder is missing', () => {
    expect(() => renderServiceWorker('const CACHE_NAME = "x";', 'draftpane-v1')).toThrow(/placeholder/);
  });
});
