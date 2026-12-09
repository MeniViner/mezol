// Tiny key→JSON store. Default: one JSON file in DATA_DIR.
// On free hosts with an ephemeral disk (Render free, Koyeb…) set UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
// (free Upstash Redis database) and accounts / personal data survive restarts.
import { readFileSync, mkdirSync } from 'node:fs';
import { open, rename } from 'node:fs/promises';
import path from 'node:path';
import { firestorePrivateStore } from './firestore-private-store.mjs';
import { firestoreFixtureStore } from './firestore-fixture-store.mjs';

function fileStore(dir, limit) {
  if (!Number.isSafeInteger(limit) || limit < 1024 || limit > 64 * 1024 * 1024)
    throw new Error('Invalid local private store byte budget');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'kv.json');
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; data = {}; }
  let writing = Promise.resolve();
  function change(apply, erasure = false) {
    const operation = writing.then(async () => {
      const next = { ...data };
      if (!apply(next)) return false;
      const bytes = JSON.stringify(next);
      // Reserve four deletion markers for the two staging Firebase identities.
      // Lowering an existing limit still permits shrinking and idempotent erasure.
      const used = Buffer.byteLength(bytes);
      if (used > limit - (erasure ? 0 : 512) &&
          used >= Buffer.byteLength(JSON.stringify(data)) && !(erasure && bytes === JSON.stringify(data)))
        throw Object.assign(new Error('Private storage capacity reached'), {status: 507});
      const temp = await open(file + '.tmp', 'w', 0o600);
      try { await temp.writeFile(bytes); await temp.sync(); }
      finally { await temp.close(); }
      await rename(file + '.tmp', file);
      data = next;
      return true;
    });
    writing = operation.catch(() => {});
    return operation;
  }
  return {
    kind: `file (${file})`,
    get: async (k) => { await writing; return structuredClone(data[k] ?? null); },
    set: (k, v) => change(next => { next[k] = structuredClone(v); return true; }),
    del: k => change(next => { delete next[k]; return true; }),
    erasePrivateDocuments: keys => change(next => {
      for (const key of keys) next[key] = { deleted: true };
      return true;
    }, true),
    deleteAccount: (user, keys) => change(next => {
      const account = next['user:' + user.id];
      if (!account || account.created !== user.created) return false;
      for (const key of ['user:' + user.id, ...keys]) delete next[key];
      return true;
    }),
    // Check the account incarnation and previous document in the same commit.
    setIfCurrent: (k, previous, value, user) => change(next => {
      const account = next['user:' + user.id];
      if (user.provider !== 'firebase' && (!account || account.created !== user.created)) return false;
      if (JSON.stringify(next[k] ?? null) !== JSON.stringify(previous)) return false;
      next[k] = structuredClone(value);
      return true;
    }),
  };
}

function upstashStore(url, token) {
  const cmd = async (...args) => {
    const res = await fetch(url, { method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(10_000) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.error) throw new Error('store: ' + (j.error || res.status));
    return j.result;
  };
  const checkOwner = `
    local owner = redis.call('GET', KEYS[1])
    if not owner then return 0 end
    local created = cjson.decode(owner).created
    if (created or cjson.null) ~= (tonumber(ARGV[1]) or cjson.null) then return 0 end`;
  return {
    kind: 'upstash',
    async erasePrivateDocuments(keys) {
      const pairs = keys.flatMap(key => ['split:' + key, JSON.stringify({deleted:true})]);
      await cmd('MSET', ...pairs);
    },
    async deleteAccount(user, keys) {
      const owned = ['user:' + user.id, ...keys].map(k => 'split:' + k);
      const script = checkOwner + "\nredis.call('DEL', unpack(KEYS)); return 1";
      return await cmd('EVAL', script, owned.length, ...owned, String(user.created ?? '')) === 1;
    },
    async setIfCurrent(k, previous, value, user) {
      // Firebase ownership was checked at the identity provider on this request.
      const script = (user.provider === 'firebase' ? '' : checkOwner) + `
        local prior = redis.call('GET', KEYS[2])
        if (prior or 'null') ~= ARGV[2] then return 0 end
        redis.call('SET', KEYS[2], ARGV[3])
        return 1`;
      return await cmd('EVAL', script, 2, 'split:user:' + user.id, 'split:' + k,
        String(user.created ?? ''), JSON.stringify(previous), JSON.stringify(value)) === 1;
    },
    get: async (k) => { const v = await cmd('GET', 'split:' + k); return v == null ? null : JSON.parse(v); },
    set: async (k, v) => { await cmd('SET', 'split:' + k, JSON.stringify(v)); },
    del: async (k) => { await cmd('DEL', 'split:' + k); },
  };
}

export function createStore(env, defaultDir) {
  if (['firestore-fixture', 'firestore-private'].includes(env.MEZOL_PRIVATE_STORE)) {
    if (env.UPSTASH_REDIS_REST_URL || env.UPSTASH_REDIS_REST_TOKEN) {
      throw new Error('Firebase storage cannot share credentials with the legacy private store');
    }
    return env.MEZOL_PRIVATE_STORE === 'firestore-private' ? firestorePrivateStore(env) : firestoreFixtureStore(env);
  }
  if (env.MEZOL_PRIVATE_STORE) throw new Error('Unknown private store profile');
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) return upstashStore(env.UPSTASH_REDIS_REST_URL.replace(/\/$/, ''), env.UPSTASH_REDIS_REST_TOKEN);
  return fileStore(env.DATA_DIR || defaultDir, Number(env.MEZOL_PRIVATE_BYTES ?? 64 * 1024 * 1024));
}
