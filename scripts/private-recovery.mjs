import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { open, link, unlink, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const magic = Buffer.from('MZKV01');
const privacyMagic = Buffer.from('MZPR01');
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
  return data;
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

function encrypt(bytes, key, header) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([header, iv, cipher.getAuthTag(), ciphertext]);
}
async function decrypt(file, key, header) {
  const bytes = await loadFile(file, limit + 34);
  if (bytes.length <= 34 || !bytes.subarray(0, 6).equals(header))
    throw new Error('Unknown recovery artifact');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(6, 18));
  decipher.setAAD(header);
  decipher.setAuthTag(bytes.subarray(18, 34));
  return Buffer.concat([decipher.update(bytes.subarray(34)), decipher.final()]);
}
function privacyIndex(data) {
  const accounts = [],
    erased = [];
  for (const [key, value] of Object.entries(data)) {
    if (key.startsWith('user:')) {
      if (!Number.isSafeInteger(value?.created) || value.created <= 0)
        throw new Error('Unknown account incarnation');
      accounts.push([key.slice(5), value.created]);
    } else if (/^(?:purchases|list-library):v1:/.test(key) && value?.deleted === true) erased.push(key);
  }
  return { accounts, erased };
}
function applyErasures(bytes, index) {
  const data = verifyKv(bytes),
    current = new Map(index.accounts);
  for (const [key, user] of Object.entries(data)) {
    if (!key.startsWith('user:')) continue;
    const id = key.slice(5);
    if (current.has(id) && current.get(id) === user.created) continue;
    for (const name of [
      key,
      'data:' + id,
      'sally:' + id,
      'purchases:v1:' + id + ':' + user.created,
      'list-library:v1:' + id + ':' + user.created
    ])
      delete data[name];
  }
  for (const key of index.erased) data[key] = { deleted: true };
  return Buffer.from(JSON.stringify(data));
}
export async function recoverPrivateStore(action, dataDir, backupFile, encodedKey, privacyFile) {
  if (
    !['snapshot', 'privacy-index', 'restore'].includes(action) ||
    !dataDir ||
    !backupFile ||
    (privacyFile && action !== 'restore')
  )
    throw new Error('Expected a supported action with a new destination');
  if (typeof encodedKey !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(encodedKey))
    throw new Error('Expected a separate 32-byte base64 MEZOL_BACKUP_KEY');
  const key = Buffer.from(encodedKey, 'base64'),
    kv = join(resolve(dataDir), 'kv.json'),
    backup = resolve(backupFile);
  if (key.length !== 32 || key.toString('base64') !== encodedKey || backup === kv)
    throw new Error('Invalid recovery configuration');
  if (action === 'restore') {
    let bytes = await decrypt(backup, key, magic);
    verifyKv(bytes);
    if (privacyFile)
      bytes = applyErasures(bytes, verifyKv(await decrypt(resolve(privacyFile), key, privacyMagic)));
    await installNew(kv, bytes);
    return;
  }
  const bytes = await loadFile(kv, limit),
    data = verifyKv(bytes);
  const index = action === 'privacy-index';
  await installNew(
    backup,
    encrypt(
      index ? Buffer.from(JSON.stringify(privacyIndex(data))) : bytes,
      key,
      index ? privacyMagic : magic
    )
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await recoverPrivateStore(
      process.argv[2],
      process.argv[3],
      process.argv[4],
      process.env.MEZOL_BACKUP_KEY,
      process.argv[5]
    );
    console.log('Private storage recovery operation completed');
  } catch {
    console.error(
      'Private storage recovery failed. Check the key, input file, output permissions and that the destination is new.'
    );
    process.exitCode = 1;
  }
}
