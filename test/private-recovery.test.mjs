import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { recoverPrivateStore } from '../scripts/private-recovery.mjs';
test('encrypted file-store backup restores exactly to a fresh target, rejects damage and preserves current data', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mz-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = '{"user:test":{"name":"private sample"},"session":1}',
    key = randomBytes(32).toString('base64');
  const archive = join(root, 'private.mzk'),
    old = join(root, 'kv.json'),
    restored = join(root, 'restored');
  await writeFile(old, original);
  await recoverPrivateStore('snapshot', root, archive, key);
  assert.equal((await readFile(archive)).includes(Buffer.from('private sample')), false);
  assert.equal((await stat(archive)).mode & 0o777, 0o600);
  await assert.rejects(() => recoverPrivateStore('snapshot', root, archive, key));
  await recoverPrivateStore('restore', restored, archive, key);
  assert.equal(await readFile(join(restored, 'kv.json'), 'utf8'), original);
  await assert.rejects(() => recoverPrivateStore('restore', root, archive, key));
  await assert.rejects(() =>
    recoverPrivateStore('restore', join(root, 'wrong'), archive, randomBytes(32).toString('base64'))
  );
  const damaged = await readFile(archive);
  damaged[damaged.length - 1] ^= 1;
  await writeFile(archive, damaged);
  await assert.rejects(() => recoverPrivateStore('restore', join(root, 'damage'), archive, key));
  assert.equal(await readFile(old, 'utf8'), original);
});

test('an independently saved privacy index keeps erased Firebase ledgers and retired cookie accounts out of a restored snapshot', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mz-privacy-restore-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = randomBytes(32).toString('base64'),
    kv = join(root, 'kv.json'),
    snapshot = join(root, 'old'),
    privacy = join(root, 'privacy');
  const old = {
    'user:alice': { created: 1 },
    'data:alice': { private: true },
    'user:bob': { created: 2 },
    'data:bob': { keep: true },
    'purchases:v1:firebase:opaque:7': { paid: 500 },
    'list-library:v1:firebase:opaque:7': { items: ['old'] }
  };
  await writeFile(kv, JSON.stringify(old));
  await recoverPrivateStore('snapshot', root, snapshot, key);
  await writeFile(
    kv,
    JSON.stringify({
      'user:alice': { created: 3 },
      'user:bob': { created: 2 },
      'purchases:v1:firebase:opaque:7': { deleted: true },
      'list-library:v1:firebase:opaque:7': { deleted: true }
    })
  );
  await recoverPrivateStore('privacy-index', root, privacy, key);
  assert.equal((await readFile(privacy)).includes(Buffer.from('alice')), false);
  const dest = join(root, 'restored');
  await assert.rejects(recoverPrivateStore('restore', dest, snapshot, key, snapshot));
  await recoverPrivateStore('restore', dest, snapshot, key, privacy);
  const data = JSON.parse(await readFile(join(dest, 'kv.json'), 'utf8'));
  assert.equal(data['user:alice'], undefined);
  assert.equal(data['data:alice'], undefined);
  assert.equal(data['data:bob'].keep, true);
  assert.deepEqual(data['purchases:v1:firebase:opaque:7'], { deleted: true });
  assert.deepEqual(data['list-library:v1:firebase:opaque:7'], { deleted: true });
});
