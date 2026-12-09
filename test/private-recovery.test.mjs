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
