#!/usr/bin/env node
// No cloud provisioning or deployment. All runtime files live under a new private directory.
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  unlinkSync,
  renameSync,
  existsSync,
} from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkReader, prepareStage, privateAddress } from '../lib/stage.mjs';

process.umask(0o077);
const app = fileURLToPath(new URL('../', import.meta.url));
const [command, path, arg, bind] = process.argv.slice(2);
if (!path || !['init', 'check', 'serve', 'select'].includes(command))
  throw Error(
    'Usage: node scripts/stage.mjs init DIR [port] [private IPv4] | check DIR | serve DIR | select DIR r7|r8',
  );
const env = process.env;
if (env.NODE_ENV === 'production') throw Error('Production deployment disabled');
if (command === 'init') {
  checkReader(env.MEZOL_SERVING_ROOT);
  const port = Number(arg ?? 8443),
    host = bind ?? '127.0.0.1';
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535 || !privateAddress(host))
    throw Error('Use an unprivileged port and a loopback or private IPv4 address');
  const dir = realpathSync(dirname(resolve(path)));
  if (
    (dir + '/').startsWith(realpathSync(app) + '/') ||
    (dir + '/').startsWith(realpathSync(env.MEZOL_SERVING_ROOT) + '/')
  )
    throw Error('Keep staging files outside source checkouts');
  mkdirSync(path, { mode: 0o700 }); // never initialize an existing runtime
  const root = realpathSync(path);
  mkdirSync(join(root, 'private'), { mode: 0o700 });
  const run = (...args) => execFileSync('openssl', args, { cwd: root, stdio: 'pipe' });
  run(
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-256',
    '-nodes',
    '-days',
    '7',
    '-subj',
    '/CN=MeZol disposable staging CA',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem',
  );
  try {
    for (const name of ['server', 'phone-a', 'phone-b']) {
      const purpose = name === 'server' ? 'serverAuth\nsubjectAltName=IP:' + host : 'clientAuth';
      writeFileSync(
        join(root, 'ext.cnf'),
        'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=' +
          purpose +
          '\n',
      );
      run(
        'req',
        '-new',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:P-256',
        '-nodes',
        '-subj',
        '/CN=MeZol stage ' + name,
        '-keyout',
        name + '.key',
        '-out',
        'request.csr',
      );
      run(
        'x509',
        '-req',
        '-in',
        'request.csr',
        '-CA',
        'ca.pem',
        '-CAkey',
        'ca.key',
        '-CAcreateserial',
        '-days',
        '7',
        '-extfile',
        'ext.cnf',
        '-out',
        name + '.pem',
      );
    }
  } finally {
    unlinkSync(join(root, 'ca.key'));
  }
  for (const name of ['request.csr', 'ext.cnf', 'ca.srl'])
    if (existsSync(join(root, name))) unlinkSync(join(root, name));
  for (const variant of ['r7', 'r8']) {
    execFileSync(
      env.MEZOL_SERVING_PYTHON || 'python3',
      ['-P', join(app, 'scripts/build-backend-fixture.py'), join(root, variant), '--variant', variant],
      {
        cwd: root,
        env: { PATH: env.PATH, PYTHONPATH: env.MEZOL_SERVING_ROOT, PYTHONDONTWRITEBYTECODE: '1' },
        stdio: 'inherit',
      },
    );
  }
  writeFileSync(
    join(root, 'stage.json'),
    JSON.stringify({ profile: 'mezol-isolated-v1', host, port, variant: 'r7' }) + '\n',
    { flag: 'wx' },
  );
}
env.MEZOL_STAGE_ROOT = realpathSync(path);
if (command === 'serve') {
  await import('../server.mjs');
} else {
  let stage = prepareStage(env);
  if (command === 'select') {
    if (!['r7', 'r8'].includes(arg) || existsSync(join(stage.root, 'writer.lock')))
      throw Error('Stop the writer before selecting r7 or r8');
    const file = join(stage.root, 'stage.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file + '.new', JSON.stringify({ ...cfg, variant: arg }) + '\n', { flag: 'wx' });
    renameSync(file + '.new', file);
    stage = prepareStage(env);
  }
  console.log(
    JSON.stringify({
      origin: stage.env.MEZOL_PUBLIC_ORIGIN,
      profile: 'isolated',
      tls: 'mutual',
      fixture: stage.release,
      accountPair: !!stage.env.MEZOL_FIREBASE_TEST_UID_SHA256,
      production: false,
    }),
  );
}
