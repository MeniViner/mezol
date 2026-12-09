import { createHash } from 'node:crypto';
import { defineConfig, type Connect, type Plugin } from 'vite';

const upstream = process.env.MEZOL_API_UPSTREAM;
const port = Number(process.env.MEZOL_FRONTEND_PORT ?? 4397);
const proxy = upstream ? { '/api/': { target: new URL(upstream).origin, changeOrigin: false } } : undefined;
const mode = process.env.MEZOL_FRONTEND_MODE === 'fixture' ? 'fixture' : 'online';

function runtimeConfig(): Plugin {
  function configure(server: { middlewares: Connect.Server }) {
    const extra = process.env.MEZOL_FRONTEND_CONFIG ? JSON.parse(process.env.MEZOL_FRONTEND_CONFIG) : {};
    server.middlewares.use('/mezol-config.json', (_request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.setHeader('Cache-Control', 'no-store');
      response.end(JSON.stringify({ ...extra, dataMode: mode }));
    });
  }
  return { name: 'mezol-runtime-config', configureServer: configure, configurePreviewServer: configure };
}

function offlineShell(): Plugin {
  return {
    name: 'mezol-offline-shell',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter(name => name !== 'index.html');
      const version = createHash('sha256').update('shell-v2|' + files.join('|')).digest('hex').slice(0, 12);
      this.emitFile({
        type: 'asset',
        fileName: 'offline-shell.js',
        source: `
const cacheName = 'mezol-shell-${version}';
const scope = new URL(self.registration.scope);
const shell = ${JSON.stringify(['./', ...files.map(name => './' + name)])};
const absolute = path => new URL(path, scope).href;
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell.map(absolute))));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('mezol-shell-') && key !== cacheName)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  if (event.notification.data?.url !== '/account/notifications') return;
  const target = new URL('account/notifications', scope).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
    const existing = clients.find(client => client.url === target);
    if (existing) return existing.focus();
    return self.clients.openWindow(target);
  }));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const local = url.pathname.slice(scope.pathname.length);
  if (local.startsWith('api/') || local === 'mezol-config.json') return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.open(cacheName).then(cache => cache.match(absolute('./')))));
    return;
  }
  if (shell.includes('./' + local)) {
    // These build-hashed public files have identical bytes for every request.
    // A module's CORS Origin header can differ from the install-time request.
    event.respondWith(caches.open(cacheName).then(cache => cache.match(url.href, { ignoreVary: true })).then(match => match || fetch(event.request)));
  }
});
`,
      });
    },
  };
}

export default defineConfig({
  plugins: [runtimeConfig(), offlineShell()],
  server: { port, strictPort: true, proxy },
  preview: { port, strictPort: true, proxy },
});
