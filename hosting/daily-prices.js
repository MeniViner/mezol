const base = 'https://meniviner.github.io/mezol-ashkelon-feed/';
const savedKey = '/ashkelon-last-verified';
const israelTime = new Intl.DateTimeFormat('he-IL', {
  timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

export function priceStatus(store) {
  const labels = [];
  if (store.verifiedAt) labels.push('המחירון פורסם ' + israelTime.format(new Date(store.verifiedAt)));
  if (store.unavailable) labels.push('מחירון טרם אומת · ' + store.unavailable);
  if (store.checkedAt) {
    labels.push('בדיקה אחרונה ' + israelTime.format(new Date(store.checkedAt)));
    if (Date.now() - Date.parse(store.checkedAt) > 48 * 3600000) labels.push('הבדיקה היומית מתעכבת');
  }
  if (store.refreshWarning) labels.push(store.refreshWarning + ' · מוצג המחירון המאומת האחרון');
  return labels;
}

async function getManifest() {
  const res = await fetch(base + 'latest.json', { cache: 'no-cache', signal: AbortSignal.timeout(7000) });
  if (!res.ok) throw new Error('Feed unavailable');
  const manifest = await res.json();
  if (!/^[a-f0-9]{64}$/.test(manifest.sha256) || !Number.isFinite(Date.parse(manifest.checkedAt))) {
    throw new Error('Invalid price manifest');
  }
  return manifest;
}

let revision;
export let savedCopy = false;
export async function hasNewPrices() {
  return (await getManifest()).sha256 !== revision;
}

export async function readDailyPrices(readBundled) {
  let cache, saved;
  try {
    cache = await caches.open('mezol-ashkelon-prices-v1');
    saved = await cache.match(savedKey);
  } catch { /* Private browsing may disable Cache Storage. */ }
  try {
    savedCopy = false;
    const manifest = await getManifest();
    if (saved && (saved.headers.get('x-revision') === manifest.sha256 ||
      Date.parse(saved.headers.get('x-checked-at')) > Date.parse(manifest.checkedAt))) {
      revision = saved.headers.get('x-revision');
      return await saved.clone().json();
    }
    const response = await fetch(base + 'catalog-' + manifest.sha256 + '.json', { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error('Catalog unavailable');
    const body = await response.arrayBuffer();
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
    if (Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('') !== manifest.sha256) {
      throw new Error('Catalog checksum mismatch');
    }
    const data = JSON.parse(new TextDecoder().decode(body));
    if (!data.stores?.length || !data.rows?.length) throw new Error('Empty catalog');
    revision = manifest.sha256;
    const headers = { 'Content-Type': 'application/json', 'x-revision': revision, 'x-checked-at': manifest.checkedAt };
    try { await cache?.put(savedKey, new Response(body, { headers })); } catch { /* Still usable online. */ }
    return data;
  } catch {
    savedCopy = true;
    if (saved) {
      try { revision = saved.headers.get('x-revision'); return await saved.json(); } catch { /* Use bundled data. */ }
    }
    return readBundled('./ashkelon.json');
  }
}
