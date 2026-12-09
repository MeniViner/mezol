import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { open, link, unlink, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const magic = Buffer.from('MZKV01');
const limit = 64 * 1024 * 1024;
async function loadFile(file, max) {
  const handle = await open(file, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size <= 0 || stats.size > max)
      throw new Error('File exceeds the local recovery bound or is empty');
    const bytes = await handle.readFile();
    if (bytes.length !== stats.size) throw new Error('File changed during read');
    return bytes;
  } finally {
    await handle.close();
  }
}
function verifyKv(bytes) {
  const data = JSON.parse(bytes.toString('utf8'));
  if (!data || Array.isArray(data) || typeof data !== 'object')
    throw new Error('Invalid private store snapshot');
}
async function installNew(file, bytes) {
  const parent = dirname(file);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const tmp = join(parent, '.mz-recovery-' + randomUUID() + '.tmp');
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await link(tmp, file); // Single atomic create. Existing data can never be replaced.
    const dir = await open(parent, 'r');
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  } finally {
    await unlink(tmp);
  }
}

export async function recoverPrivateStore(action, dataDir, backupFile, encodedKey) {
  if (!['snapshot', 'restore'].includes(action) || !dataDir || !backupFile)
    throw new Error('Use snapshot|restore DATA_DIR BACKUP_FILE');
  if (typeof encodedKey !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(encodedKey))
    throw new Error('Expected a separate 32-byte base64 MEZOL_BACKUP_KEY');
  const key = Buffer.from(encodedKey, 'base64'),
    kv = join(resolve(dataDir), 'kv.json'),
    backup = resolve(backupFile);
  if (key.length !== 32 || key.toString('base64') !== encodedKey || backup === kv)
    throw new Error('Invalid recovery configuration');
  if (action === 'snapshot') {
    const plain = await loadFile(kv, limit);
    verifyKv(plain);
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(magic);
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    await installNew(backup, Buffer.concat([magic, iv, cipher.getAuthTag(), ciphertext]));
  } else {
    const bytes = await loadFile(backup, limit + 34);
    if (!bytes.subarray(0, 6).equals(magic) || bytes.length <= 34) throw new Error('Unknown backup format');
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(6, 18));
    decipher.setAAD(magic);
    decipher.setAuthTag(bytes.subarray(18, 34));
    const plain = Buffer.concat([decipher.update(bytes.subarray(34)), decipher.final()]);
    verifyKv(plain);
    await installNew(kv, plain);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await recoverPrivateStore(
      process.argv[2],
      process.argv[3],
      process.argv[4],
      process.env.MEZOL_BACKUP_KEY
    );
    console.log('Private storage recovery operation completed');
  } catch {
    console.error(
      'Private storage recovery failed. Check the key, input file, output permissions and that the destination is new.'
    );
    process.exitCode = 1;
  }
}
