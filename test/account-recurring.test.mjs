import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {accountService} from '../lib/account-platform.mjs';
import {createStore} from '../lib/store.mjs';
import {purchaseKey} from '../lib/purchases.mjs';
import {ownerScope} from '../lib/private-profile.mjs';

test('AC-160/161 recurring favorites require consent and a deliberate choice, deferral expires on repurchase',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'mezol-repeats-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=createStore({},dir);
  const user={provider:'firebase',id:'firebase:repeat-test',created:100};
  let clock=Date.now();
  const account=accountService(store,()=>clock);
  const write=(action,revision,body)=>account.write(user,action,{scope:ownerScope(user),operationId:'op-'+revision,revision,...body});
  const ledger={};
  const buy=async index=>{
    const sessionId='s'+index;
    ledger['trip:'+sessionId]={sessionId,finished:true,receipts:[{closedAt:new Date(++clock).toISOString(),
      items:[{id:'milk',name:'חלב',quantity:2,unit:'package',productId:'a'.repeat(32)}]}]};
    await store.set(purchaseKey(user),ledger);
  };
  const suggestions=async()=> (await account.read(user,'suggestions')).suggestions;
  await write('consents',0,{settings:{learning:true,personalization:true}});
  await buy(1);
  assert.deepEqual(await suggestions(),[]);
  await buy(2);
  const [{suggestionId}]=await suggestions();
  const feedback={suggestionId,consentRevision:1};
  await write('feedback',1,{...feedback,response:'defer'});
  assert.deepEqual(await suggestions(),[]);
  await buy(3);
  assert.equal((await suggestions())[0].observedPurchases,3);
  assert.deepEqual((await account.read(user,'profile')).profile.preferences,[]);
  await write('feedback',2,{...feedback,response:'accept',rememberAsFavorite:true});
  const [favorite]=(await account.read(user,'profile')).profile.preferences;
  assert.equal(favorite.kind,'preferred');
  assert.equal(favorite.targetId,'a'.repeat(32));
  await write('feedback',3,{...feedback,response:'reject'});
  await buy(4);
  assert.deepEqual(await suggestions(),[]);
  await write('reset-learning',4,{});
  assert.deepEqual((await account.read(user,'profile')).profile.preferences,[favorite]);
  assert.deepEqual(await suggestions(),[]);
});
