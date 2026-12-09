// Offline operator CLI. The replica is a separate local D runtime with its own
// usage ledger. Never open the live pilot or transfer receipt bytes to Python.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBasketTerms } from '../lib/basket-promotions.mjs';
import { checkReceiptPair, ReceiptCheckError } from '../lib/receipt-check.mjs';

const bridge = fileURLToPath(new URL('../serving/bridge.py', import.meta.url));
const env = process.env;

async function readInput() {
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 64_000) throw new ReceiptCheckError('input_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function verifyProof(hash) {
  const root = env.MEZOL_RECEIPT_PROOFS;
  if (!root || !isAbsolute(root)) return false;
  let handle;
  try {
    handle = await open(
      join(root, hash + '.redacted'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    const file = await handle.stat();
    if (!file.isFile() || !file.size || file.size > 2_000_000) return false;
    const digest = createHash('sha256');
    let bytes = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false, end: file.size })) {
      digest.update(chunk);
      bytes += chunk.length;
    }
    return bytes === file.size && digest.digest('hex') === hash;
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

async function localRuntime(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = await handle.stat();
    if (!file.isFile() || file.size < 1 || file.size > 16_000) return null;
    const data = Buffer.alloc(file.size + 1);
    const { bytesRead } = await handle.read(data, 0, data.byteLength, 0);
    if (bytesRead !== file.size) return null;
    const config = JSON.parse(data.subarray(0, bytesRead).toString('utf8'));
    if (config.backend !== 'local' || !config.namespace || !isAbsolute(config.runtime_dir)) return null;
    return await realpath(config.runtime_dir);
  } finally {
    await handle.close();
  }
}

async function readRelease(at, requests) {
  const root = env.MEZOL_SERVING_ROOT,
    config = env.MEZOL_RECEIPT_REPLICA;
  const replica = config && isAbsolute(config) && (await localRuntime(config));
  if (
    !root ||
    !isAbsolute(root) ||
    !replica ||
    (env.MEZOL_SERVING_STORAGE && replica === (await localRuntime(env.MEZOL_SERVING_STORAGE)))
  )
    throw new ReceiptCheckError('separate_local_replica_required');
  const child = spawnSync(
    env.MEZOL_SERVING_PYTHON || 'python3',
    ['-P', bridge, '--storage-config', config, '--at', at],
    {
      timeout: 15_000,
      killSignal: 'SIGKILL',
      maxBuffer: 2_000_000,
      encoding: 'utf8',
      cwd: root,
      env: { PATH: env.PATH, PYTHONPATH: root, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
      input: requests.map((request) => JSON.stringify(request)).join('\n') + '\n'
    }
  );
  if (child.error || child.status !== 0) throw new ReceiptCheckError('replica_unavailable');
  return child.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

try {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !['--feed-only', '--field'].includes(mode))
    throw new ReceiptCheckError('usage_check_receipts_feed_only_or_field_via_stdin');
  const record = await readInput();
  const result = await checkReceiptPair(record, {
    field: mode === '--field',
    readRelease,
    verifyProof,
    terms: await loadBasketTerms(record?.release_id)
  });
  console.log(JSON.stringify(result));
  if (result.result === 'discrepancy') process.exitCode = 1;
} catch (error) {
  // Never echo an offending field, receipt, filesystem path or child log.
  console.error(
    JSON.stringify({
      result: 'blocked',
      reason: error instanceof ReceiptCheckError ? error.message : 'invalid_input_or_source',
      release_authorized: false
    })
  );
  process.exitCode = 2;
}
