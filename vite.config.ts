import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vitest/config';

const SW_SOURCE = fileURLToPath(new URL('./src/sw.js', import.meta.url));
const SW_PLACEHOLDER = '__SW_CACHE_NAME__';

export function swCacheName(version: string): string {
  return `draftpane-v${version}`;
}

export function renderServiceWorker(source: string, cacheName: string): string {
  if (!source.includes(SW_PLACEHOLDER)) {
    throw new Error(`Service worker source is missing the ${SW_PLACEHOLDER} placeholder`);
  }
  return source.replaceAll(SW_PLACEHOLDER, JSON.stringify(cacheName));
}

function readVersion(): string {
  const pkg: unknown = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  const version = (pkg as { version?: unknown }).version;
  if (typeof version !== 'string' || version === '') {
    throw new Error('package.json is missing a version');
  }
  return version;
}

function buildServiceWorker(): string {
  return renderServiceWorker(readFileSync(SW_SOURCE, 'utf8'), swCacheName(readVersion()));
}

// Emits /sw.js with its cache name derived from the package.json version, so
// bumping the version is enough to retire old caches on the next deploy.
function serviceWorkerPlugin(): Plugin {
  return {
    name: 'draftpane-service-worker',
    configureServer(server) {
      server.middlewares.use('/sw.js', (_req, res) => {
        res.setHeader('Content-Type', 'text/javascript');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(buildServiceWorker());
      });
    },
    buildStart() {
      this.addWatchFile(SW_SOURCE);
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: buildServiceWorker() });
    },
  };
}

export default defineConfig({
  plugins: [serviceWorkerPlugin()],
  build: { target: 'es2022' },
  test: { environment: 'happy-dom' },
});
