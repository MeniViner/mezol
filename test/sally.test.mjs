import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('legacy sessions no longer offer an external shopping account connection', async (t) => {
  // Exercise the real HTTP handlers offline, with an isolated store.
  const dir = mkdtempSync(join(tmpdir(), 'mezol-sally-'));
  Object.assign(process.env, { DATA_DIR: dir, INVITE_CODE: '', UPSTASH_REDIS_REST_URL: '' });
  let server;
  t.mock.method(http.Server.prototype, 'listen', function () { server = this; return this; });
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  await import('../server.mjs');

  function call(method, path, body, cookie = '') {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      method, url: path, headers: { cookie }, socket: { remoteAddress: 'local' },
    });
    return new Promise((resolve) => {
      const res = {
        setHeader(name, value) { if (name === 'set-cookie') this.cookie = value.split(';')[0]; },
        writeHead(status) { this.status = status; },
        end(raw) { resolve({ ...JSON.parse(raw), status: this.status, cookie: this.cookie }); },
      };
      server.emit('request', req, res);
    });
  }
  const credentials = username => ({ username, password: 'test-only' });
  const alice = (await call('POST', '/api/auth/register', credentials('alice'))).cookie;
  const result = await call('GET','/api/session',null,alice);
  assert.equal(result.data.user.name, 'alice');
  assert.equal(Object.hasOwn(result.data.user,'sallyUrl'),false);
  assert.equal((await call('PUT','/api/me/sally',{url:'',account:'alice'},alice)).status,404);
});
