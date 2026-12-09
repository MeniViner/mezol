import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Rehearsal credentials are read from an owner-only file. Use only provisioned
// synthetic identities from the restricted MeZol integration service.
const { settings, testUsers } = JSON.parse(await readFile(process.argv[2]));
const api = 'https://mezol-backend-integration.onrender.com';
const site = 'https://me-zol.web.app';
const prefix = site + '/__mezol_backend_check__/';
const guestSource = 'offline-' + randomBytes(6).toString('hex');
assert.equal(settings.MEZOL_FIREBASE_AUTH_PROJECT, 'me-zol');
assert.equal(testUsers.length, 3);
assert.ok(testUsers.every(({ uid, email }) => /^mezol-cloud-[a-f0-9]{12}-(tester-[ab]|outsider)$/.test(uid) &&
  email === uid + '@example.invalid'));

const packageName = process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE) : 'playwright';
const { chromium, devices } = await import(packageName);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  async function mobile(name) {
    const context = await browser.newContext({ ...devices[name], serviceWorkers: 'block' });
    // Serve only the harness and SDK locally inside Playwright. All Firebase
    // token exchanges and API operations use their real HTTPS service origins.
    await context.route(prefix + '**', async route => {
      const module = new URL(route.request().url()).pathname.split('/').at(-1);
      if (module === 'index.html') return route.fulfill({contentType:'text/html',body:'<!doctype html><title>MeZol integration check</title>'});
      if (!/^[a-z-]+\.mjs$/.test(module)) return route.abort();
      return route.fulfill({contentType:'application/javascript',body:await readFile(new URL('../sdk/' + module,import.meta.url))});
    });
    const page = await context.newPage();
    const open = async () => {
      await page.goto(prefix + 'index.html');
      await page.evaluate(async () => {
        const { openOfflineShopping } = await import('./offline-shopping.mjs');
        const { guestLibrary } = await import('./guest-library.mjs');
        window.guest = await guestLibrary(await openOfflineShopping(), 'scoped-mobile');
      });
    };
    await open();
    return { context, page, open };
  }

  const a = await mobile('iPhone 13');
  const b = await mobile('Pixel 7');
  async function login(page, user) {
    const result = await page.evaluate(async ({ api, key, webKey, user }) => {
      const response = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + webKey, {
        method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({email:user.email,password:user.password,returnSecureToken:true}),
      });
      if (!response.ok) return { status:response.status };
      const { localId, idToken } = await response.json();
      const { createMeZolClient } = await import('./client.mjs');
      window.client = createMeZolClient({ origin:api, integrationKey:key, token:async()=>idToken });
      return { status:200, matches:localId===user.uid };
    }, { api, key:settings.MEZOL_INTEGRATION_KEY, webKey:settings.MEZOL_FIREBASE_WEB_API_KEY, user });
    assert.deepEqual(result,{status:200,matches:true});
  }

  await a.context.setOffline(true);
  await a.page.evaluate(async id => {
    await guest.save('list',{id,name:'Synthetic phone list',items:[{id:'need-1',name:'Demo',quantity:1,unit:'piece'}]},
      {localRevision:0,operationId:'prepare'});
  },guestSource);
  assert.equal(await b.page.evaluate(async () => (await guest.read()).library.lists.length),0);
  await a.context.setOffline(false);
  await Promise.all([login(a.page,testUsers[0]),login(b.page,testUsers[1])]);
  const preview = await a.page.evaluate(async id => {
    const target = await client.read('account','profile');
    return guest.review(target,{listIds:[id]});
  },guestSource);
  assert.equal(await b.page.evaluate(async body => {
    try { await client.mutate('account','import-guest',body); } catch(error) {return error.status;}
  },preview.request),409);
  assert.equal(await a.page.evaluate(async plan => {
    try {
      await guest.confirm(plan,async input => {
        await client.mutate('account','import-guest',input);
        throw Error('response-lost');
      });
    } catch(error) {return error.message;}
  },preview),'response-lost');

  await a.open();
  await login(a.page,testUsers[0]);
  const imported = await a.page.evaluate(async () => {
    const pending=await guest.pending();
    return guest.confirm(pending.preview,input=>client.mutate('account','import-guest',input));
  });
  assert.equal(imported.replayed,true);
  const listId=imported.mapping.lists[0].targetId;
  assert.equal(await a.page.evaluate(async id => (await client.read('lists','list',{id})).name,listId),'Synthetic phone list');
  await login(a.page,testUsers[1]);
  assert.equal(await a.page.evaluate(async id => {
    try {await client.read('lists','list',{id});} catch(error) {return error.status;}
  },listId),404);
  await login(b.page,testUsers[2]);
  assert.equal(await b.page.evaluate(async () => {
    try {await client.read('lists','index');} catch(error) {return error.status;}
  }),401);
  console.log(JSON.stringify({ independentChromiumMobileContexts:2, offlineGuest:true, foreignScope:409,
    lostAcknowledgementRecovered:true, accountSwitchIsolated:404, nonCohort:401 }));
} finally {
  await browser.close();
}
