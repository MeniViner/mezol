import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { createStore } from '../lib/store.mjs';
import { sourceListsKey } from '../lib/source-lists.mjs';
import { purchaseService, purchaseKey, eraseFirebasePurchaseAccount } from '../lib/purchases.mjs';
import { firebasePurchaseOwner } from '../lib/firebase-purchase-auth.mjs';

const exec = promisify(execFile);
const available = ['redis-server','redis-cli'].every(cmd => spawnSync(cmd, ['--version']).status === 0);

test('two independent services claim one stop through Redis atomic compare-and-set', {skip: !available}, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mz-redis-'));
  const socket = path.join(dir, 'redis.sock');
  const redis = spawn('redis-server', ['--port','0','--unixsocket',socket,'--save','','--appendonly','no'],
    {cwd:dir, stdio:['ignore','pipe','pipe']});
  const closed = once(redis, 'exit');
  let adapter;
  t.after(async () => {
    if (adapter?.listening) {
      adapter.closeAllConnections();
      await new Promise(resolve => adapter.close(resolve));
    }
    redis.kill();
    await closed;
    await rm(dir, {recursive:true,force:true});
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Redis startup timeout')), 5000);
    const lines = createInterface({input:redis.stdout});
    lines.on('line', line => {
      if (/ready to accept connections/i.test(line)) { clearTimeout(timer); resolve(); }
    });
    redis.once('exit', () => {clearTimeout(timer); reject(new Error('Redis stopped'));});
  });
  await ready;
  // Translate only the HTTP envelope. The production Lua runs in real Redis.
  adapter = http.createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const command = JSON.parse(body).map(String);
      const {stdout} = await exec('redis-cli', ['--json','-s',socket,...command]);
      res.end(JSON.stringify({result:JSON.parse(stdout)}));
    } catch (error) {
      res.writeHead(500); res.end(JSON.stringify({error:error.message}));
    }
  });
  await new Promise(resolve => adapter.listen(0, '127.0.0.1', resolve));
  const env = {UPSTASH_REDIS_REST_URL:'http://127.0.0.1:'+adapter.address().port,UPSTASH_REDIS_REST_TOKEN:'test'};
  const one = createStore(env), two = createStore(env);
  const owner = {id:'shopper',created:1812345678901};
  await one.set('user:'+owner.id, owner);
  const services = [purchaseService(one, null), purchaseService(two, null)];
  const start = {sessionId:'session',revision:0,basket:{settings:{stores:[{id:'store',region:'region'}]},
    changes:[{id:'milk',name:'חלב',quantity:2,unit:'package',productId:null}]}};
  const {token} = await services[0].preview(owner, start);
  await services[0].mutate(owner, {...start, token, operationId:'create'}, 'confirm');
  const close = {sessionId:'session',revision:1,operationId:'close',stop:{storeId:'store',picked:[{id:'milk',quantity:1}],paidCents:500}};
  const responses = await Promise.all(services.map(service => service.mutate(owner, close, 'close-stop')));
  assert.deepEqual(responses.map(x=>x.replayed).sort(),[false,true]);
  assert.equal((await services[1].get(owner,'session')).receipts.length,1);
  const external = firebasePurchaseOwner('demo-mezol-purchases',owner.id,owner.created);
  await assert.rejects(services[0].get(external,'session'),err => err.status === 404);
  const fresh = await services[1].preview(external,start);
  await services[1].mutate(external,{...start,token:fresh.token,operationId:'create'},'confirm');
  const key = purchaseKey(external), obsolete = await two.get(key);
  const listKey = sourceListsKey(external);
  await two.set(listKey,{revision:1});
  await eraseFirebasePurchaseAccount(one,external);
  assert.deepEqual(await two.get(listKey),{deleted:true});
  assert.equal(await two.setIfCurrent(listKey,{revision:1},{revision:2},external),false);
  assert.equal(await two.setIfCurrent(key,obsolete,obsolete,external),false);
  assert.deepEqual(await two.get(key),{deleted:true});
  await assert.rejects(services[0].get(external,'session'),err => err.status === 410);
  assert.equal((await services[0].get(owner,'session')).receipts.length,1);
  const incarnation = {...owner,created:owner.created + 1};
  await one.set('user:'+owner.id, incarnation);
  assert.equal(await one.deleteAccount(owner, ['test-key']), false);
  await one.set('test-key', 'private');
  assert.equal(await two.deleteAccount(incarnation, ['test-key']), true);
  assert.equal(await one.get('test-key'), null);
  await assert.rejects(services[1].mutate(owner,{sessionId:'session',revision:2,operationId:'finish'},'finish'),
    err => err.status === 409);
});
