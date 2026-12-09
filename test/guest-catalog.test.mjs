import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cloudAccess, cloudContract } from '../lib/cloud-integration.mjs';
import { guestCatalogAdmission } from '../lib/guest-catalog.mjs';
import { createMeZolClient } from '../sdk/client.mjs';

const origin = 'https://api.example.test';
const allowed = 'https://me-zol.web.app';
const config = {
  key: 'secret-key', authority: 'api.example.test', env: {MEZOL_PUBLIC_ORIGIN: origin},
  retailer: {}, guestCatalog: true, privateEnabled: true, privateGuest: true,
  allowedOrigins: new Set([origin, allowed]),
};
const privateShopping = {'GET /api/account/v1/private-data': () => {}};

function access(options) {
  const { pathname = '/api/serving/v1', method = 'POST', headers = {}, ...overrides } = options;
  const request = {method, headers: {host:'api.example.test',...headers}};
  const response = {
    headers: new Map(),
    setHeader(key, value) { this.headers.set(key, value); },
    writeHead(status) { this.status = status; return this; },
    end() {},
  };
  cloudAccess({...config,...overrides}, request, response, method + ' ' + pathname, pathname, privateShopping);
  return response;
}

test('guest catalog routes accept the approved origin and keep account and readiness gates', () => {
  assert.equal(access({ headers: {origin:allowed} }).headers.get('cache-control'), 'no-store');
  assert.equal(access({ headers: {origin:allowed} }).headers.get('access-control-allow-origin'), allowed);
  assert.throws(() => access({headers: {origin:'https://me-zol.web.app.example.test'}}), {status: 403});
  assert.throws(() => access({headers: {host:'another.example.test'}}), {status: 403});
  assert.throws(() => access({headers: {'sec-fetch-site':'cross-site'}}), {status: 403});
  assert.throws(() => access({ pathname:'/readyz', method:'GET'}), {status: 403});
  assert.equal(access({ pathname:'/readyz', method:'GET', headers:{'x-mezol-integration-key':'secret-key'} }).headers.get('cache-control'), 'no-store');
  assert.throws(() => access({ pathname:'/api/account/v1/private-data',method:'GET' }), {status:401});
  assert.doesNotThrow(() => access({ pathname:'/api/account/v1/private-data',method:'GET',headers:{authorization:'Bearer mocked'} }));
  assert.throws(() => access({ pathname:'/api/account/v1/private-data',method:'GET',headers:{authorization:'Bearer mocked'},privateGuest:false }), {status: 403});
  assert.throws(() => access({ pathname:'/api/auth/register',headers:{'x-mezol-integration-key':'secret-key'} }), {status:404});
  assert.throws(() => access({ guestCatalog:false }), {status:403});
});

test('preflight and hosted OpenAPI describe the same guest and private bearer routes', () => {
  const headers = {origin:allowed,'access-control-request-headers':'content-type',
    'access-control-request-method':'POST'};
  assert.equal(access({method:'OPTIONS',headers}).status,204);
  assert.throws(() => access({method:'OPTIONS',headers,guestCatalog:false}), {status:403});
  assert.throws(() => access({method:'OPTIONS',headers:{...headers,'access-control-request-headers':'content-type,unlisted'}}), {status:403});
  const accountHeaders = {...headers,'access-control-request-headers':'authorization','access-control-request-method':'GET'};
  assert.equal(access({pathname:'/api/account/v1/private-data',method:'OPTIONS',headers:accountHeaders}).status,204);
  const base=readFileSync(new URL('../docs/backend-v0.7/openapi.json',import.meta.url));
  const api = JSON.parse(cloudContract(base, config));
  assert.deepEqual(api.paths['/api/serving/v1'].post.security,[]);
  assert.deepEqual(api.paths['/api/account/v1/private-data'].get.security,[{firebaseIdToken:[]}]);
  assert.ok(api.components.schemas.ServingRequest.oneOf.some(row=>row.$ref.endsWith('/Request_basket')));
  assert.ok(!api.components.schemas.ServingRequest.oneOf.some(row=>row.$ref.endsWith('/Request_directory')));
  assert.equal(api.paths['/api/serving/v1'].post['x-operation-response-schemas'].directory,undefined);
  const legacy = JSON.parse(cloudContract(base, {...config,guestCatalog:false,privateGuest:false}));
  assert.deepEqual(legacy.paths['/api/serving/v1'].post.security,[{integrationKey:[],firebaseIdToken:[]}]);
});

test('public API does not expose bulk directory or internal quote operations', () => {
  const admit = guestCatalogAdmission();
  assert.throws(() => admit({operation:'directory'}), {status:400});
  assert.throws(() => admit({operation:'basket_for_checkout'}), {status:400});
  assert.doesNotThrow(() => admit({operation:'regions'}));
  for (let i=0;i<120;i++) assert.doesNotThrow(() => admit({operation:'basket'}));
  assert.throws(() => admit({operation:'basket'}), {status:429});
});

test('SDK explicitly opts into credentialless cross-origin requests and token-only private calls', async () => {
  const previous = globalThis.location;
  globalThis.location = {origin:allowed};
  const requests = [];
  try {
    assert.throws(() => createMeZolClient({origin}), /same API origin/);
    assert.throws(() => createMeZolClient({origin:'http://api.example.test',publicApi:true}), /public API HTTPS origin/);
    assert.throws(() => createMeZolClient({origin,publicApi:true,integrationKey:'s'.repeat(43)}), /public API HTTPS origin/);
    const client=createMeZolClient({origin,publicApi:true,token:async()=> 'fixture-token',fetcher:async(url,init)=>{
      requests.push({url, ...init});
      return Response.json(url.pathname.endsWith('/serving/v1')
        ? {schema_version:1,release_id:'a'.repeat(64),source_context:{kind:'retailer_snapshot'}}
        : {success:true,data:{}});
    }});
    await client.catalog({operation:'regions'});
    await client.read('account','private-data');
    assert.equal(requests[0].url.origin,origin);
    assert.equal(requests[0].headers.authorization,undefined);
    assert.equal(requests[1].headers.authorization,'Bearer fixture-token');
    for (const call of requests) {
      assert.equal(call.credentials,'omit');
      assert.equal(call.headers['x-mezol-integration-key'],undefined);
      assert.equal(call.redirect,'error');
    }
  } finally {
    if (previous === undefined) delete globalThis.location;
    else globalThis.location=previous;
  }
});
