import test from 'node:test';
import assert from 'node:assert/strict';
import {cohortConfiguration} from '../scripts/stage-accounts.mjs';
import {checkAccountPair} from '../scripts/check-account-pair.mjs';
import {createHash} from 'node:crypto';

const config={project:'mezol-review',webApiKey:'fixture-key-for-local-validation',uids:['dev-first','dev-second']};
const hash=v=>createHash('sha256').update(v).digest('hex');

test('stage policy and app use one cohort, reject production, invalid identifiers and duplicate accounts',()=>{
  const {account,rules}=cohortConfiguration(config);
  assert.deepEqual(account.uidHashes,config.uids.map(hash));
  assert.ok(!JSON.stringify(account).includes(config.uids[0]));
  assert.ok(!rules.includes(config.webApiKey));
  assert.ok(rules.includes('request.auth.uid in ["dev-first","dev-second"]'));
  for (const patch of [{project:'me-zol'},{project:'demo-foo'},{uids:['dev','dev']},{uids:['abc','x" || true']},{uids:['a']}]) {
    assert.throws(()=>cohortConfiguration({...config,...patch}));
  }
});

test('hosted preflight excludes mixed origins, aliases, expired evidence and non-probe content',()=>{
  const challenge='b'.repeat(64), now=Date.now(), origin='https://192.168.10.5:8443';
  const env={MEZOL_FIREBASE_AUTH_PROJECT:config.project,MEZOL_PUBLIC_ORIGIN:origin,
    MEZOL_FIREBASE_TEST_UID_SHA256:config.uids.map(hash).join(','),MEZOL_PAIR_CHALLENGE:challenge};
  const reports=config.uids.map((uid,i)=>({version:1,project:config.project,origin,challenge,
    account:hash(JSON.stringify(['account',challenge,hash(uid)])),
    installation:hash('install'+i),owner:hash('scope'+i),observedAt:new Date(now).toISOString()}));
  assert.equal(checkAccountPair(reports,env,now).physicalDevicesVerified,false);
  for (const patch of [{origin:'https://invalid.example'},{owner:reports[0].owner},{extra:'unexpected'},
    {observedAt:new Date(now+1).toISOString()},{account:hash('other')},{challenge:'x'}]) {
    assert.throws(()=>checkAccountPair([reports[0],{...reports[1],...patch}],env,now));
  }
});
