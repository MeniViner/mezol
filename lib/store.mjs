// Tiny key→JSON store. Default: one JSON file in DATA_DIR.
// On free hosts with an ephemeral disk (Render free, Koyeb…) set UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
// (free Upstash Redis database) and accounts / personal data survive restarts.
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

function fileStore(dir) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'kv.json');
  let data = {};
  try { if (existsSync(file)) data = JSON.parse(readFileSync(file, 'utf8')); } catch { data = {}; }
  let timer = null, writing = Promise.resolve();
  const flush = () => (writing = writing.then(async () => { await writeFile(file + '.tmp', JSON.stringify(data)); await rename(file + '.tmp', file); }).catch(() => {}));
  const save = () => { clearTimeout(timer); timer = setTimeout(flush, 300); };
  return {
    kind: `file (${file})`,
    get: async (k) => data[k] ?? null,
    set: async (k, v) => { data[k] = v; save(); },
    del: async (k) => { delete data[k]; save(); },
  };
}

function upstashStore(url, token) {
  const cmd = async (...args) => {
    const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(10_000) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.error) throw new Error('store: ' + (j.error || res.status));
    return j.result;
  };
  return {
    kind: 'upstash',
    get: async (k) => { const v = await cmd('GET', 'split:' + k); return v == null ? null : JSON.parse(v); },
    set: async (k, v) => { await cmd('SET', 'split:' + k, JSON.stringify(v)); },
    del: async (k) => { await cmd('DEL', 'split:' + k); },
  };
}

export function createStore(env, defaultDir) {
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) return upstashStore(env.UPSTASH_REDIS_REST_URL.replace(/\/$/, ''), env.UPSTASH_REDIS_REST_TOKEN);
  return fileStore(env.DATA_DIR || defaultDir);
}
