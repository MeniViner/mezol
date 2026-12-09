// The v0.7 review service is a separate, private TLS origin with a local replica.
// It never imports the operator's legacy credentials, customer store or publisher.
import { execFileSync } from 'node:child_process';
import {
  readFileSync,
  realpathSync,
  lstatSync,
  openSync,
  closeSync,
  unlinkSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { isIPv4 } from 'node:net';
import { X509Certificate } from 'node:crypto';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const lock = read(new URL('../docs/backend-v0.7/integration-lock.json', import.meta.url));
function requireStage(value, problem) {
  if (!value) throw new Error('Staging preflight failed: ' + problem);
}
export function checkReader(root) {
  requireStage(isAbsolute(root || ''), 'set MEZOL_SERVING_ROOT');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  requireStage(
    git('rev-parse', 'HEAD') === lock.national_revision,
    'reader revision differs from integration lock',
  );
  requireStage(
    !git('status', '--porcelain', '--untracked-files=normal'),
    'use a clean, dedicated reader checkout',
  );
}
export function privateAddress(host) {
  return isIPv4(host) && /^(?:127\.0\.0\.1$|10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(host);
}
function privatePath(file, directory = false) {
  const stat = lstatSync(file);
  requireStage(
    (directory ? stat.isDirectory() : stat.isFile()) &&
      realpathSync(file) === file &&
      !(stat.mode & 0o077) &&
      stat.uid === process.getuid(),
    'need owner-only file or directory: ' + file,
  );
  return file;
}
export function prepareStage(env) {
  if (
    env.MEZOL_NATIONAL_SHOPPING === '1' &&
    (env.NODE_ENV === 'production' ||
      (!env.MEZOL_STAGE_ROOT &&
        !['127.0.0.1', '::1'].includes(env.HOST || (env.PORT ? '0.0.0.0' : '127.0.0.1'))))
  ) {
    throw new Error('v0.7 national API has no public/production approval. Use loopback or isolated staging.');
  }
  if (!env.MEZOL_STAGE_ROOT) return null;
  requireStage(env.NODE_ENV !== 'production', 'production disabled');
  process.umask(0o077);
  const root = privatePath(realpathSync(env.MEZOL_STAGE_ROOT), true);
  const config = read(privatePath(join(root, 'stage.json')));
  const { host, port, variant } = config;
  requireStage(
    config.profile === 'mezol-isolated-v1' &&
      privateAddress(host) &&
      Number.isSafeInteger(port) &&
      port >= 1024 &&
      port <= 65535 &&
      ['r7', 'r8'].includes(variant),
    'private host, port or variant',
  );
  checkReader(env.MEZOL_SERVING_ROOT);
  const base = privatePath(join(root, variant), true);
  const fixture = read(privatePath(join(base, 'fixture.json')));
  const storage = privatePath(join(base, 'storage.json'));
  const objects = read(storage);
  requireStage(
    objects.backend === 'local' &&
      objects.namespace === 'frontend-fixture' &&
      objects.runtime_dir === privatePath(join(base, 'objects'), true) &&
      !objects.limits &&
      fixture.variant === variant &&
      fixture.kind === 'synthetic_fixture' &&
      /^[a-f0-9]{64}$/.test(fixture.release_id),
    'isolated local fixture required',
  );
  const tls = {
    minVersion: 'TLSv1.3',
    requestCert: true,
    rejectUnauthorized: true,
    ca: readFileSync(privatePath(join(root, 'ca.pem'))),
    cert: readFileSync(privatePath(join(root, 'server.pem'))),
    key: readFileSync(privatePath(join(root, 'server.key'))),
  };
  const cert = new X509Certificate(tls.cert);
  requireStage(
    cert.checkIP(host) &&
      Date.parse(cert.validFrom) <= Date.now() &&
      Date.parse(cert.validTo) > Date.now() &&
      cert.verify(new X509Certificate(tls.ca).publicKey),
    'invalid server certificate',
  );
  const scoped = {
    PATH: env.PATH,
    HOST: host,
    PORT: String(port),
    DATA_DIR: privatePath(join(root, 'private'), true),
    MEZOL_PUBLIC_ORIGIN: 'https://' + host + ':' + port,
    MEZOL_NATIONAL_SHOPPING: '1',
    MEZOL_SERVING_ROOT: env.MEZOL_SERVING_ROOT,
    MEZOL_SERVING_PYTHON: env.MEZOL_SERVING_PYTHON || 'python3',
    MEZOL_SERVING_STORAGE: storage,
    MEZOL_SERVING_DATA_KIND: fixture.kind,
    MEZOL_SERVING_AT: fixture.at,
    MEZOL_REQUIRED_RELEASE: fixture.release_id,
    MEZOL_READER_COUNT: '2',
    MEZOL_API_REQUESTS_PER_MINUTE: '240',
    MEZOL_PRIVATE_BYTES: String(16 * 1024 * 1024),
  };
  const accountFile = join(root, 'test-accounts.json');
  if (existsSync(accountFile)) {
    const { project, webApiKey, uidHashes } = read(privatePath(accountFile));
    requireStage(
      typeof project === 'string' &&
        !project.startsWith('demo-') &&
        project !== 'me-zol' &&
        /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) &&
        typeof webApiKey === 'string' &&
        webApiKey.length >= 20 &&
        Array.isArray(uidHashes) &&
        uidHashes.length === 2 &&
        new Set(uidHashes).size === 2 &&
        uidHashes.every((x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)),
      'need an isolated Firebase project and two test identities',
    );
    Object.assign(scoped, {
      MEZOL_FIREBASE_AUTH_PROJECT: project,
      MEZOL_FIREBASE_WEB_API_KEY: webApiKey,
      MEZOL_FIREBASE_TEST_UID_SHA256: uidHashes.join(','),
    });
  }
  return { root, tls, env: scoped, authority: host + ':' + port, release: fixture.release_id };
}
export function claimStage(root) {
  const file = join(root, 'writer.lock');
  const fd = openSync(file, 'wx', 0o600);
  writeFileSync(fd, String(process.pid));
  closeSync(fd);
  process.once('exit', () => {
    try {
      if (readFileSync(file, 'utf8') === String(process.pid)) unlinkSync(file);
    } catch {}
  });
}
export function stageRouteAllowed(route, path, privateShopping) {
  return (
    Object.hasOwn(privateShopping, route) ||
    [
      'GET /healthz',
      'POST /api/serving/v1',
      'POST /api/route/v1/estimate',
      'GET /api/contract/v1/openapi.json',
    ].includes(route) ||
    (route.startsWith('GET ') &&
      (path.startsWith('/api/sdk/v1/') || /^\/api\/catalog\/v1\/images(?:\/|$)/.test(path)))
  );
}
