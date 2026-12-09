import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const frontend = join(root, 'frontend');
const engine = process.env.MEZOL_SERVING_ROOT;
const python = process.env.MEZOL_SERVING_PYTHON || 'python3';
const local = '127.0.0.1';
const project = 'demo-mezol-frontend-checks';
const lock = JSON.parse(await readFile(join(root, 'docs/backend-v0.7/integration-lock.json'), 'utf8'));

if (!engine) throw new Error('Set MEZOL_SERVING_ROOT to the paired national reader checkout.');
if (execFileSync('git', ['-C', engine, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== lock.national_revision) {
  throw new Error('The national reader checkout must match integration-lock.json.');
}
await readFile(join(frontend, 'dist', 'index.html'));
const workspace = await mkdtemp(join(tmpdir(), 'mezol-frontend-e2e-'));
const processes = [];

function start(label, command, args, options = {}, capture = false) {
  const child = spawn(command, args, { cwd: root, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', ...options });
  const task = { label, child, output: '', done: once(child, 'exit') };
  task.done.catch(() => {});
  const stdout = chunk => { task.output = (task.output + chunk.toString()).slice(-10_000); };
  child.stdout?.on('data', stdout);
  child.stderr?.on('data', stdout);
  processes.push(task);
  return task;
}

async function completed(task) {
  const [code] = await task.done;
  if (code !== 0) throw new Error(task.label + ' exited with ' + code);
}

async function freePorts() {
  const listeners = Array.from({ length: 8 }, () => createServer());
  try {
    await Promise.all(listeners.map(server => {
      server.listen(0, local);
      return once(server, 'listening');
    }));
    return listeners.map(server => server.address().port);
  } finally {
    await Promise.all(listeners.map(server => new Promise(resolve => server.close(resolve))));
  }
}

async function ready(url, task, options, valid = response => response.ok) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && task.child.exitCode === null && task.child.signalCode === null) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(1800) });
      if (await valid(response)) return;
    } catch { /* The service has not started listening yet. */ }
    await sleep(300);
  }
  throw new Error(task.label + ' did not become ready at ' + url);
}

try {
  const [auth, firestore, websocket, hub, logging, r7, r8, browser] = await freePorts();
  await copyFile(join(root, 'firestore.rules'), join(workspace, 'firestore.rules'));
  const emulatorConfig = join(workspace, 'firebase.json');
  await writeFile(emulatorConfig, JSON.stringify({
    firestore: { rules: 'firestore.rules' },
    emulators: {
      auth: { host: local, port: auth },
      firestore: { host: local, port: firestore, websocketPort: websocket },
      hub: { host: local, port: hub },
      logging: { host: local, port: logging },
      ui: { enabled: false },
    },
  }));
  const emulators = start('Auth and Firestore emulators', 'firebase', [
    'emulators:start', '--only', 'auth,firestore', '--project', project, '--config', emulatorConfig,
  ], { cwd: workspace }, true);
  const fixtureEnv = { ...process.env, PYTHONPATH: engine, PYTHONDONTWRITEBYTECODE: '1' };
  const variants = [['r7', r7], ['r8', r8]];
  await Promise.all(variants.map(([variant]) => completed(start('build ' + variant, python,
    ['scripts/build-backend-fixture.py', join(workspace, variant), '--variant', variant], { env: fixtureEnv }))));
  await Promise.all([
    ready('http://' + local + ':' + auth + '/emulator/v1/projects/' + project + '/config', emulators),
    ready('http://' + local + ':' + firestore + '/', emulators),
  ]);

  const servingEnv = {
    ...process.env, HOST: local, MEZOL_API_REQUESTS_PER_MINUTE: '1200', MEZOL_NATIONAL_SHOPPING: '1', MEZOL_SERVING_DATA_KIND: 'synthetic_fixture',
    MEZOL_SERVING_AT: '2026-12-08T08:00:00Z', MEZOL_SERVING_ROOT: engine, MEZOL_SERVING_PYTHON: python,
    MEZOL_FIREBASE_AUTH_PROJECT: project, MEZOL_FIREBASE_USE_AUTH_EMULATOR: '1',
    FIREBASE_AUTH_EMULATOR_HOST: local + ':' + auth, FIRESTORE_EMULATOR_HOST: local + ':' + firestore,
  };
  await Promise.all(variants.map(async ([variant, port]) => {
    const backend = start('local API ' + variant, process.execPath, ['server.mjs'], {
      env: { ...servingEnv, PORT: String(port), DATA_DIR: join(workspace, variant, 'private'),
        MEZOL_SERVING_STORAGE: join(workspace, variant, 'storage.json') },
    }, true);
    await ready('http://' + local + ':' + port + '/api/serving/v1', backend, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation: 'regions' }),
    }, async response => response.ok && (await response.json()).source_context?.kind === 'synthetic_fixture');
  }));
  const baseURL = 'http://' + local + ':' + browser;
  const preview = start('built frontend', process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', local], {
    cwd: frontend,
    env: { ...process.env, MEZOL_FRONTEND_PORT: String(browser), MEZOL_FRONTEND_MODE: 'fixture',
      MEZOL_API_UPSTREAM: 'http://' + local + ':' + r7, MEZOL_FRONTEND_CONFIG: JSON.stringify({ firebase: {
        projectId: project, apiKey: 'demo-key', appId: project,
        authEmulator: 'http://' + local + ':' + auth, firestoreEmulator: local + ':' + firestore,
      } }) },
  }, true);
  await ready(baseURL + '/mezol-config.json', preview, {}, async response => response.ok && (await response.json()).dataMode === 'fixture');
  await completed(start('Playwright', process.execPath, [
    'node_modules/@playwright/test/cli.js', 'test', '--workers=1', ...process.argv.slice(2),
  ], { cwd: frontend, env: {
    ...process.env, MEZOL_E2E_URL: baseURL, MEZOL_E2E_BUILD: '1', MEZOL_E2E_AUTH: '1',
    MEZOL_E2E_FIXTURE_FILE: join(workspace, 'r7', 'fixture.json'),
    MEZOL_E2E_REVISED_ORIGIN: 'http://' + local + ':' + r8,
  } }));
} catch (error) {
  for (const { label, output } of processes) if (output) process.stderr.write(label + '\n' + output + '\n');
  throw error;
} finally {
  await Promise.all(processes.reverse().map(async ({ child, done }) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGINT');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { await done; } catch { /* The original error is handled above. */ }
    finally { clearTimeout(timer); }
  }));
  await rm(workspace, { recursive: true, force: true });
}
