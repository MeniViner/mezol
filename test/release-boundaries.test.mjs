import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createStore } from '../lib/store.mjs';
import { travelEstimates, travelKey } from '../lib/travel-estimates.mjs';
import { prepareStage, privateAddress } from '../lib/stage.mjs';
import { createMeZolClient, comparisonScope, shoppingScanSession } from '../sdk/client.mjs';
import { servingExecutor } from '../lib/serving.mjs';
import { readFileSync } from 'node:fs';

const spec = JSON.parse(readFileSync(new URL('../docs/backend-v0.7/openapi.json', import.meta.url)));
test('staging SDK supports browser client certificates without changing public defaults', async()=>{
  const credentials=[];
  const fetcher=async (_,options)=>{
    credentials.push(options.credentials);
    return Response.json({schema_version:1,release_id:'a'.repeat(64)});
  };
  const origin='https://127.0.0.1:8443';
  for (const mutualTls of [false,true])
    await createMeZolClient({origin,mutualTls,fetcher}).catalog({operation:'regions'});
  assert.deepEqual(credentials,['omit','same-origin']);
  assert.throws(()=>createMeZolClient({origin:'http://127.0.0.1:8443',mutualTls:true}));
});
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mz-boundary-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('SDK issues every authenticated method at the declared path and rejects undeclared or unsafe writes', async () => {
  let seen;
  const client = createMeZolClient({
    origin: 'https://example.invalid',
    token: async () => 'test',
    fetcher: async (url, opts) => {
      seen = [url.pathname, opts.method, opts.headers.authorization];
      return Response.json({ success: true, data: {} });
    },
  });
  for (const [path, operations] of Object.entries(spec.paths)) {
    const [, , domain, , name] = path.split('/');
    if (!['account', 'lists', 'purchases'].includes(domain)) continue;
    for (const method of Object.keys(operations)) {
      seen = null;
      if (method === 'get') await client.read(domain, name);
      else if (method === 'post') await client.mutate(domain, name, {});
      else await client.erasePrivateData({ scope: 'a'.repeat(64), confirm: 'erase-private-shopping-data' });
      assert.deepEqual(seen, [path, method.toUpperCase(), 'Bearer test']);
    }
  }
  seen = null;
  assert.throws(() => client.mutate('account', 'profile', {}));
  assert.throws(() => client.mutate('lists', 'save-list'));
  await assert.rejects(client.erasePrivateData({ confirm: 'erase-private-shopping-data' }));
  assert.equal(seen, null);
  const broken = createMeZolClient({
    origin: 'https://example.invalid',
    fetcher: async () => Response.json({}),
  });
  await assert.rejects(broken.read('account', 'profile'), (e) => e.code === 'incompatible_contract');
  const full = createMeZolClient({
    origin: 'https://example.invalid',
    fetcher: async () => Response.json({}, { status: 503, headers: { 'retry-after': '1' } }),
  });
  await assert.rejects(full.catalog({ operation: 'regions' }), (e) => e.retryAfterSeconds === 1);
});

test('a full private store rejects bytes atomically and can still recover capacity', async (t) => {
  const dir = await temporary(t),
    env = { MEZOL_PRIVATE_BYTES: '1024' },
    kv = createStore(env, dir);
  await kv.set('ok', 'a'.repeat(490));
  await assert.rejects(kv.set('lost', 'ש'.repeat(70)), (e) => e.status === 507);
  assert.equal(await createStore(env, dir).get('lost'), null);
  for (const id of ['a','b']) {
    const keys = ['list-library','purchases'].map(k=>k+':v1:firebase:'+id.repeat(43)+':1796803200000');
    await kv.erasePrivateDocuments(keys);
    await kv.erasePrivateDocuments(keys);
    for (const key of keys) assert.deepEqual(await createStore(env,dir).get(key),{deleted:true});
  }
  await kv.del('ok');
  await kv.set('new', 'ok');
  assert.equal(await createStore(env, dir).get('new'), 'ok');
  assert.throws(() => createStore({ MEZOL_PRIVATE_BYTES: '167772160' }, dir));
});

test('review configuration has no production mode or wildcard public bind', () => {
  for (const host of ['0.0.0.0', '8.8.8.8', 'localhost', '192.168.0.256', '172.32.0.1'])
    assert.equal(privateAddress(host), false);
  for (const host of ['127.0.0.1', '192.168.0.1', '10.0.0.1', '172.31.0.1']) assert.ok(privateAddress(host));
  for (const override of [{ NODE_ENV: 'production' }, { HOST: '0.0.0.0' }, { PORT: '4000' }])
    assert.throws(() => prepareStage({ MEZOL_NATIONAL_SHOPPING: '1', ...override }));
  assert.throws(() => servingExecutor({ MEZOL_NATIONAL_SHOPPING: '1', MEZOL_READER_COUNT: '5' }));
});

test('licensed routes require matching proof bytes on each read, including after withdrawal', async (t) => {
  const dir = await temporary(t),
    now = Date.parse('2026-12-09T10:00:00Z'),
    read = travelEstimates(dir, () => now);
  const scope = { origin_zone: 'demo', store_ids: ['mezol:store:v1:9900000000004:1:1'] };
  const proof = Buffer.from('synthetic permission test'),
    hash = createHash('sha256').update(proof).digest('hex');
  const record = {
    ...scope,
    schema_version: 1,
    journey: 'return_to_origin',
    distance_m: 1200,
    duration_s: 200,
    observed_at: new Date(now - 10).toISOString(),
    valid_until: new Date(now + 100).toISOString(),
    kind: 'verified_provider',
    status: 'approved',
    source: {
      scope: 'display_route_estimates',
      provider: 'test',
      revision: 't1',
      license: 'synthetic test',
      attribution: 'test',
      evidence_sha256: hash,
    },
  };
  const file = join(dir, travelKey(scope.origin_zone, scope.store_ids) + '.json');
  await writeFile(file, JSON.stringify(record));
  assert.equal((await read(scope)).state, 'unavailable');
  await mkdir(join(dir, 'proofs'));
  await writeFile(join(dir, 'proofs', hash), proof);
  assert.equal((await read(scope)).distance_m, 1200);
  await writeFile(file, JSON.stringify({ ...record, status: 'withdrawn' }));
  assert.equal((await read(scope)).state, 'unavailable');
  await writeFile(file, JSON.stringify(record));
  await writeFile(join(dir, 'proofs', hash), 'changed');
  assert.equal((await read(scope)).state, 'unavailable');
});

test('scoped camera frames require explicit confirmation, suppress repeats and never authorize stale choices', () => {
  let now = 2000;
  const scan = shoppingScanSession({ clock: () => now });
  const release = 'b'.repeat(64),
    id = 'a'.repeat(32);
  const reply = {
    lookup_state: 'exact',
    delivery: { mode: 'server' },
    products: [{ id }],
    release_id: release,
  };
  const first = scan.observe(reply, id);
  assert.equal(first.proposal.kind, 'match');
  assert.equal(scan.observe(reply, id).state, 'duplicate');
  assert.throws(() => scan.confirm(first.proposal, 'wrong'));
  assert.throws(() => scan.confirm(first.proposal, release));
  const reviewed = scan.observe(reply, id);
  assert.equal(scan.confirm(reviewed.proposal, release).productId, id);
  assert.throws(() => scan.confirm(reviewed.proposal, release));
  const second = scan.observe(reply, 'other');
  assert.equal(second.proposal.kind, 'substitution');
  now += 31000;
  assert.throws(() => scan.confirm(second.proposal, release));
  assert.equal(scan.observe(reply).proposal.kind, 'addition');
  assert.equal(scan.observe({ ...reply, lookup_state: 'ambiguous' }).state, 'review_lookup');
  assert.equal(
    comparisonScope(
      { store_ids: ['a', 'b'], required_store_ids: ['a'], lines: [] },
      { excludedStoreIds: ['a'] },
    ).state,
    'needs_review',
  );
});

test('legacy production server keeps health and session while denying the whole candidate API',async t=>{
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const {createInterface}=await import('node:readline');
  const dir=await temporary(t);
  const child=spawn(process.execPath,['server.mjs'],{env:{PATH:process.env.PATH,NODE_ENV:'production',
    HOST:'127.0.0.1',PORT:'0',DATA_DIR:dir},stdio:['ignore','pipe','inherit']});
  const closed=once(child,'close');
  t.after(async()=>{child.kill();await closed});
  const [line]=await once(createInterface({input:child.stdout}),'line',{signal:AbortSignal.timeout(5000)});
  const base='http://127.0.0.1:'+line.match(/localhost:(\d+)/)[1];
  for(const path of ['/healthz','/api/session']) assert.equal((await fetch(base+path)).status,200);
  for(const [path,operations] of Object.entries(spec.paths)){
    if (path === '/healthz') continue;
    for(const method of Object.keys(operations)){
      assert.equal((await fetch(base+path,{method})).status,404,path);
    }
  }
});
