import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

test('real loopback purchase routes resume a private cart, enforce its scope and preserve its history across a server restart',async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'mezol-v07-http-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  let child, origin, close;
  async function start() {
    child = spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{
      env:{PATH:process.env.PATH,HOST:'127.0.0.1',PORT:'0',DATA_DIR:dir,SESSION_SECRET:'fixture-local-http-only',MEZOL_NATIONAL_SHOPPING:'0'},
      stdio:['ignore','pipe','ignore']});
    close = once(child,'close');
    const output = createInterface({input:child.stdout});
    const [line] = await once(output,'line',{signal:AbortSignal.timeout(5000)});
    const port = /localhost:(\d+)/.exec(line)?.[1];
    assert.ok(port);
    origin='http://127.0.0.1:'+port;
  }
  async function stop() { if(child){child.kill();await close;child=null;} }
  t.after(stop);
  await start();
  async function call(endpoint,body,cookie,expected=200) {
    const response=await fetch(origin+'/api/'+endpoint,{method:body?'POST':'GET',
      headers:{'content-type':'application/json',...(cookie && {cookie})},...(body && {body:JSON.stringify(body)}),
      signal:AbortSignal.timeout(5000)});
    assert.equal(response.status,expected,endpoint);
    return {cookie:response.headers.get('set-cookie')?.split(';')[0],data:(await response.json()).data};
  }
  const register = name => call('auth/register',{username:name,password:'local-fixture-password'});
  const a = (await register('journey-a')).cookie, b = (await register('journey-b')).cookie;
  const op = (action,body,cookie=a,status) => call('purchases/v1/'+action,body,cookie,status);
  const base={sessionId:'manual',revision:0,basket:{priceMode:'list_only',settings:{stores:[]},changes:[
    {id:'shelf',name:'פריט מדף',productId:null,unit:'package',quantity:2}]}};
  const {data:quote} = await op('preview',base);
  await op('confirm',{...base,operationId:'confirm',token:quote.token});
  await op('plan?sessionId=manual&revision=1',null,b,404);
  await op('collect',{sessionId:'manual',revision:1,operationId:'pick',pick:{id:'shelf',quantity:1,storeId:null}});
  await op('observe-shelf',{sessionId:'manual',revision:2,operationId:'observe',
    observation:{id:'shelf',storeId:null,unitCents:425,basis:'package'}});
  await stop(); await start();
  const resumed=(await op('session?sessionId=manual')).data;
  assert.equal(resumed.visits[0].cart.totalCents,425);
  await op('undo',{sessionId:'manual',revision:3,operationId:'undo-price',undoOf:'observe'});
  const payment={sessionId:'manual',revision:4,operationId:'seal',stop:{storeId:null,paidCents:425,paymentScope:'collected_items'}};
  const [one,two] = await Promise.all([op('close-stop',payment),op('close-stop',payment)]);
  assert.equal([one,two].filter(reply=>reply.data.replayed).length,1);
  const finish={sessionId:'manual',revision:5,operationId:'complete',nextSessionId:'next',
    decisions:[{id:'shelf',action:'next_trip'}]};
  assert.equal((await op('finish',finish)).data.session.remainderSessionId,'next');
  assert.equal((await op('session?sessionId=next')).data.remaining.lines[0].quantity,1);
  assert.equal((await op('history?limit=1')).data.items[0].sessionId,'manual');
  assert.deepEqual((await op('history?limit=1',null,b)).data.items,[]);
  const restored=(await op('restore',{sessionId:'new',revision:0,operationId:'copy',sourceSessionId:'manual',basis:'purchased'})).data.session;
  assert.equal(restored.totals.original.totalCents,null);
  assert.equal(restored.receipts.length,0);
});
