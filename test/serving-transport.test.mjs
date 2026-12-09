import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fetchAndUnpack } from '../lib/retailer-archive.mjs';
import { servingRoute } from '../lib/serving.mjs';

const run = promisify(execFile);

test('serving negotiates both gzip paths and preserves no-store and CORS variance', async t => {
  const labels = { basket: 'קפה קלוי'.repeat(600), product: 'קפה קלוי'.repeat(30_000) };
  const handler = servingRoute({ MEZOL_SERVING_DATA_KIND: 'retailer_snapshot' }, async ({ operation }) => ({
    status: 200, data: { label: labels[operation] },
  }));
  const server = createServer((req, res) => {
    res.setHeader('vary', 'Origin');
    return handler(req, res);
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));

  for (const [operation, acceptEncoding, compressed] of [
    ['basket', 'gzip, deflate', true],
    ['product', 'gzip;q=0.7', true],
    ['basket', 'gzip; q=0.000, identity', false],
  ]) {
    const response = await fetch('http://127.0.0.1:' + server.address().port, {
      method: 'POST', headers: { 'content-type': 'application/json', 'accept-encoding': acceptEncoding },
      body: JSON.stringify({ operation }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Origin, Accept-Encoding');
    assert.equal(response.headers.get('content-encoding'), compressed ? 'gzip' : null);
    const timing = response.headers.get('server-timing');
    assert.match(timing, /wire_json;dur=\d/);
    assert.match(timing, /wire_encode;dur=\d/);
    assert.equal(/wire_gzip;dur=\d/.test(timing), compressed);
    assert.deepEqual(await response.json(), {
      label: labels[operation],
      source_context: { kind: 'retailer_snapshot', access: 'published_release', evaluation_clock: 'current' },
    });
  }
});

test('archive verifies SHA-256 and ZIP CRC and rejects unsafe members before extraction', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'mezol-serving-transport-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const archive = join(workspace, 'archive.zip');
  const directory = () => mkdtemp(join(workspace, 'extracted-'));
  const makeArchive = extra => run('python3', ['-I', '-c', `
import sys
from zipfile import ZipFile
with ZipFile(sys.argv[1], 'w') as archive:
    archive.writestr('retailer-release.json', '{}')
    archive.writestr('serving/mezol/v1/manifest.json', '{}')
    archive.writestr('serving/mezol/v1/a.json', 'verified-body')
    archive.writestr('serving/mezol/v1/b.json', '{}')
    if sys.argv[2]:
        archive.writestr(sys.argv[2], '{}')
`, archive, extra]);
  const extract = (bytes, path, digest = createHash('sha256').update(bytes).digest('hex')) =>
    fetchAndUnpack({ MEZOL_SERVING_PYTHON: 'python3' }, new Response(bytes), bytes.length, digest, path);

  await makeArchive('');
  const original = await readFile(archive);
  const valid = await directory();
  const timings = await extract(original, valid);
  assert.ok(timings.archive_transfer_ms >= 0 && timings.archive_unpack_ms >= 0);
  assert.equal(await readFile(join(valid, 'serving/mezol/v1/a.json'), 'utf8'), 'verified-body');
  assert.deepEqual((await readdir(valid)).sort(), ['retailer-release.json', 'serving']);

  await assert.rejects(extract(original, await directory(), '0'.repeat(64)), /Release checksum mismatch/);
  const corrupted = Buffer.from(original);
  corrupted[corrupted.indexOf('verified-body')] ^= 1;
  await assert.rejects(extract(corrupted, await directory()), /Bad CRC-32/);

  await makeArchive('serving/../escaped.json');
  const rejected = await directory();
  await assert.rejects(extract(await readFile(archive), rejected), /Invalid release member/);
  assert.deepEqual(await readdir(rejected), ['bundle.zip']);
});
