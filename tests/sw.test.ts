// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { renderServiceWorker } from '../vite.config';

const ORIGIN = 'https://draftpane.test';
const CACHE = 'draftpane-vtest';

interface FetchEvent {
  request: Request;
  respondWith(response: Promise<Response>): void;
}

/** A basic (same-origin) response, as the browser would hand the service worker. */
function basic(body: string, contentType: string, status = 200): Response {
  const response = new Response(body, { status, headers: { 'content-type': contentType } });
  Object.defineProperty(response, 'type', { value: 'basic' });
  return response;
}

function loadWorker(network: (url: string) => Response) {
  const stores = new Map<string, Map<string, Response>>();
  const open = (name: string) => {
    let store = stores.get(name);
    if (!store) stores.set(name, (store = new Map()));
    const entries = store;
    return {
      put: vi.fn(async (request: Request | string, response: Response) => {
        entries.set(typeof request === 'string' ? request : request.url, response);
      }),
      match: async (request: Request | string) => entries.get(typeof request === 'string' ? request : request.url),
    };
  };
  const listeners = new Map<string, (event: FetchEvent) => void>();
  const context = createContext({
    URL,
    Response,
    fetch: async (request: Request | string) => network(typeof request === 'string' ? request : request.url),
    caches: {
      open: async (name: string) => open(name),
      match: async (request: Request) => {
        for (const store of stores.values()) {
          const hit = store.get(request.url);
          if (hit) return hit;
        }
        return undefined;
      },
    },
    self: {
      location: new URL(ORIGIN),
      addEventListener: (type: string, listener: (event: FetchEvent) => void) => listeners.set(type, listener),
    },
  });
  const source = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');
  runInContext(renderServiceWorker(source, CACHE), context);

  const request = async (path: string): Promise<Response | undefined> => {
    let result: Promise<Response> | undefined;
    listeners.get('fetch')?.({ request: new Request(`${ORIGIN}${path}`), respondWith: (response) => (result = response) });
    return result;
  };
  const cached = (name: string, path: string) => stores.get(name)?.get(`${ORIGIN}${path}`);
  return { request, cached, seed: (name: string, path: string, response: Response) => open(name).put(`${ORIGIN}${path}`, response) };
}

describe('service worker fetch caching', () => {
  it('caches hashed assets served with their real type', async () => {
    const worker = loadWorker(() => basic('export {}', 'text/javascript'));
    const response = await worker.request('/assets/index-abc.js');
    expect(await response?.text()).toBe('export {}');
    expect(worker.cached(CACHE, '/assets/index-abc.js')).toBeDefined();
  });

  it('does not cache the SPA fallback page served for a removed asset', async () => {
    const worker = loadWorker(() => basic('<!doctype html>', 'text/html; charset=utf-8'));
    const response = await worker.request('/assets/katex-old.js');
    expect(response?.headers.get('content-type')).toContain('text/html');
    expect(worker.cached(CACHE, '/assets/katex-old.js')).toBeUndefined();
  });

  it('serves a cached copy instead of the SPA fallback when one exists', async () => {
    const worker = loadWorker(() => basic('<!doctype html>', 'text/html'));
    await worker.seed(CACHE, '/assets/katex-old.js', basic('export default 1', 'text/javascript'));
    const response = await worker.request('/assets/katex-old.js');
    expect(await response?.text()).toBe('export default 1');
  });

  it('still caches HTML outside /assets/', async () => {
    const worker = loadWorker(() => basic('<!doctype html>', 'text/html'));
    await worker.request('/');
    expect(worker.cached(CACHE, '/')).toBeDefined();
  });
});
