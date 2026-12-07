// The directory and emergency basket are produced daily by the public importer.
// Full price files are requested only for branches selected on this device.
const feed = "https://meniviner.github.io/mezol-ashkelon-feed/";
const tables = "https://www.over.org.il/api/prices/table/";
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const cacheName = "mezol-national-v1";
const pending = new Map();
const completed = new Map();
let backupTask, backupLoaded = 0;
const keyPath = (key) => "/national-cache/" + encodeURIComponent(key);
async function read(key) {
  try { return await (await (await caches.open(cacheName)).match(keyPath(key)))?.json(); }
  catch { return null; }
}
async function write(key, value) {
  try { await (await caches.open(cacheName)).put(keyPath(key), new Response(JSON.stringify(value))); }
  catch { /* A full device cache does not prevent an online comparison. */ }
}
async function json(url, timeout = 20000) {
  const r = await fetch(url, {credentials:"omit", cache:"no-store", signal:AbortSignal.timeout(timeout)});
  if (!r.ok) throw Error("Price source " + r.status);
  return r.json();
}
function validFile(x) {
  return x && dayPattern.test(x.day) && x.stores && Object.keys(x.stores).length > 0;
}
async function publication(file) {
  const cached = await read(file);
  for (const url of [feed + file, "/" + file]) {
    try {
      const next = await json(url, 6500);
      if (!validFile(next)) continue;
      if (validFile(cached) && cached.day > next.day) return cached;
      await write(file, next);
      return next;
    } catch { /* Try the independently hosted copy. */ }
  }
  if (validFile(cached)) return cached;
  throw Error("National publication unavailable");
}
export function decodeDirectory(file) {
  const stores = [];
  const cities = new Set(Object.values(file.stores).map(row => row[3]));
  const counts = new Map();
  for (const key of Object.keys(file.stores)) {
    const [chain,,number] = key.split("|"), pair = chain + "|" + number;
    counts.set(pair,(counts.get(pair) || 0) + 1);
  }
  for (const [key, row] of Object.entries(file.stores)) {
    if (!/^[a-z0-9_:-]+\|\d+\|\d+$/i.test(key) || !Array.isArray(row)) continue;
    const [kind, label, address, city, , type, stamp, gln, inferred] = row;
    if (!city || !label || String(type) === "2" || /(?:אונליין|אינטרנט|online)/iu.test(label)) continue;
    if (label !== city && cities.has(label) || /^(?:https?:|www\.)/i.test(address) || key.startsWith("wolt:") || /(?:^אתר |חנות אינטרנט|און ליין|סגור לצמיתות)/u.test(label)) continue;
    const name = label.includes(kind) ? label : kind + " · " + label;
    const [chain,,number] = key.split("|");
    stores.push({id:"il-" + key, key, chain:kind, name, label, address, city, gln,
      uniqueStore:counts.get(chain + "|" + number) === 1,
      inferred:!!inferred, fileStamp: stamp || "", date:stamp?.slice(0,10) || null, national:true});
  }
  // Freshmarket also lists Super Yuda outlets under its own retailer ID.
  // These two official directories must identify one physical numbered address.
  const yuda = new Map(), parent = new Map();
  for (const store of stores) {
    const isParent = store.key.startsWith("cerberus:freshmarket|");
    if (!isParent && !store.key.startsWith("cerberus:yuda_ho|")) continue;
    const municipalCode = Number(file.stores[store.key][4]);
    if (!municipalCode || !store.address || !/\d/.test(store.address) || !store.label.includes("יודה")) continue;
    const address = JSON.stringify([municipalCode,store.city,store.address.trim().replace(/\s+/g," ")]);
    const registry = isParent ? parent : yuda;
    registry.set(address,registry.has(address) ? null : store);
  }
  const duplicates = new Set();
  for (const [address, listed] of parent) {
    const publisher = yuda.get(address);
    if (!publisher?.fileStamp || !listed || listed.fileStamp) continue;
    publisher.alternateIds = [listed.id];
    duplicates.add(listed.id);
  }
  return stores.filter(store => !duplicates.has(store.id));
}
export async function nationalDirectory() {
  return decodeDirectory(await publication("national-directory.json"));
}
function barcode(code) {
  if (!/^(?:\d{8}|\d{12,14})$/.test(code) || /^(?:02|2)/.test(code)) return false;
  const sum = [...code].reverse().reduce((s, n, i) => s + Number(n) * (i % 2 ? 3 : 1), 0);
  return sum % 10 === 0;
}
export function priceLine(row, store) {
  const code = String(row.item_code_bare || row.item_code || ""), price = Math.round(Number(row.item_price) * 100);
  if (!/^\d+$/.test(code) || !row.item_name || !Number.isSafeInteger(price) || price <= 0) return null;
  const weight = /^(?:1|true)$/i.test(String(row.is_weighted));
  if (!weight && !/^(?:0|false)$/i.test(String(row.is_weighted))) return null;
  const unit = row.unit_qty || row.unit_of_measure || "";
  if (weight && (Number(row.quantity) !== 1 || !/^(?:קג|קילוגרם|קילוגרמים|kg)$/i.test(unit.replace(/["״׳' .]/g,"")))) return null;
  const global = !weight && barcode(code) && String(row.item_code) === code;
  return [global ? code : (store.gln || store.key.split("|")[0]) + "-" + code,
    row.item_name, Number(row.quantity) || 0, unit, row.manufacturer_name || "", price, weight];
}
function query(table, params) {
  return json(tables + table + "?" + new URLSearchParams(params));
}
async function fullBranch(store) {
  const [chain, sub_chain_id, store_id] = store.key.split("|");
  const identity = {chain, sub_chain_id, store_id};
  const coverage = await query("prices_coverage", {...identity, order:"-snapshot_date", limit:12});
  let source = coverage.rows.find(r => r.chain === chain && String(r.store_id) === store_id &&
    String(r.sub_chain_id) === sub_chain_id && r.price_file && r.price_file_time && r.price_items > 0);
  if (!source && store.uniqueStore) {
    // Some chains publish sub-chain 1 in Stores and 0 in PriceFull.
    // Verify the branch label in the prices before accepting a different ID.
    const history = await query("prices_coverage",{chain,store_id,order:"-snapshot_date",limit:20});
    const dated = history.rows.filter(r => r.chain === chain && String(r.store_id) === store_id &&
      r.price_file && r.price_file_time && r.price_items > 0);
    const recent = dated.filter(r => r.snapshot_date === dated[0]?.snapshot_date);
    if (recent.length === 1) {
      const candidate = {...identity,sub_chain_id:String(recent[0].sub_chain_id)};
      const probe = await query("prices_market",{...candidate,columns:"chain,sub_chain_id,store_id,store_name,address",limit:1});
      const match = probe.rows[0];
      if (match?.chain === chain && String(match.store_id) === store_id &&
          String(match.sub_chain_id) === candidate.sub_chain_id && match.store_name?.trim() === store.label?.trim() &&
          (!store.address || store.address.trim() === match.address?.trim())) {
        identity.sub_chain_id = candidate.sub_chain_id;
        source = recent[0];
      }
    }
  }
  if (!source) throw Error("No published branch price file");
  const publisher = /^PriceFull(\d{13})-/i.exec(source.price_file)?.[1];
  const scopedStore = {...store,gln:publisher || store.gln};
  const unique = new Map();
  let offset = 0, snapshotDay;
  const columns = "chain,sub_chain_id,store_id,item_code,item_code_bare,item_name,manufacturer_name,quantity,unit_qty,unit_of_measure,is_weighted,item_price,as_of";
  while (true) {
    const page = await query("prices_market", {...identity, columns, order:"item_code", limit:1000, offset});
    if (!Array.isArray(page.rows) || page.rows.length === 0 && page.has_more) throw Error("Incomplete page");
    for (const row of page.rows) {
      if (row.chain !== chain || String(row.sub_chain_id) !== identity.sub_chain_id || String(row.store_id) !== store_id ||
          !dayPattern.test(row.as_of) || (snapshotDay && snapshotDay !== row.as_of)) throw Error("Inconsistent branch snapshot");
      snapshotDay = row.as_of;
      const line = priceLine(row, scopedStore);
      if (!line) continue;
      const prior = unique.get(line[0]);
      if (prior === undefined) unique.set(line[0],line);
      else if (prior && (prior[5] !== line[5] || prior[6] !== line[6])) unique.set(line[0],null);
    }
    offset += page.rows.length;
    if (!page.has_more) break;
    if (offset > 200000) throw Error("Incomplete branch");
  }
  const rows = [...unique.values()].filter(Boolean);
  if (!rows.length || snapshotDay !== source.price_file_time.slice(0,10)) throw Error("Unverified branch date");
  return {key:store.key, rows, date:snapshotDay, stamp:source.price_file_time, source:"גרסאות לעם",
    checkedAt:new Date().toISOString(), partial:false};
}
const retailerFeed = "https://meniviner.github.io/mezol-retailer-prices/";
async function retailerBranch(store) {
  const [chain, , number] = store.key.split("|");
  const folder = retailerFeed + chain.replace(":", "-") + "/";
  const index = await json(folder + "index.json", 9000);
  let fileKey = store.key;
  if (!index.stores?.[fileKey] && store.uniqueStore) {
    const alias = index.aliases?.[store.key];
    if (alias?.name === store.label?.trim() && (!store.address || store.address.trim() === alias.address)) {
      const parts = alias.target.split("|");
      if (parts[0] === chain && /^\d+$/.test(parts[1]) && parts[2] === number) fileKey = alias.target;
    }
  }
  const sub = fileKey.split("|")[1];
  const entry = index.stores?.[fileKey];
  if (!entry || !["retailer","archive"].includes(entry.source) ||
      !/^[a-f0-9]{64}$/.test(entry.sha256) || !Number.isSafeInteger(entry.count) || entry.count < 1 ||
      !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(entry.stamp) ||
      !/^PriceFull\d{13}-/i.test(entry.file) ||
      entry.binding && (entry.binding.name !== store.label?.trim() || entry.binding.address !== (store.address || "").trim()) ||
      store.gln && store.gln !== entry.gln) {
    throw Error("No matching retailer file");
  }
  const url = folder + Number(sub) + "-" + Number(number) + ".gz?v=" + entry.sha256;
  const r = await fetch(url, {credentials:"omit", cache:"no-store", signal:AbortSignal.timeout(18000)});
  if (!r.ok) throw Error("Retailer file unavailable");
  const bytes = await r.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,"0")).join("");
  if (hex !== entry.sha256) throw Error("Retailer file changed during publication");
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const data = await new Response(stream).json();
  if (data.key !== fileKey || data.gln !== entry.gln || data.file !== entry.file ||
      data.stamp !== entry.stamp || !Array.isArray(data.rows) || data.rows.length !== entry.count) {
    throw Error("Unverified retailer file");
  }
  const source = entry.source === "retailer" ? "קובץ הרשת ישירות" : "קובץ הרשת מארכיון גרסאות לעם";
  return {key:store.key, rows:data.rows, date:entry.stamp.slice(0,10), stamp:entry.stamp,
    source, checkedAt:entry.checkedAt, fullBackup:true, partial:false};
}
async function emergency(store) {
  if (Date.now() - backupLoaded > 3600000) { backupTask = null; backupLoaded = Date.now(); }
  backupTask ||= publication("national-backup.json").catch(e => { backupTask = null; throw e; });
  const file = await backupTask;
  const quotes = file.stores[store.key] || {};
  const rows = [], dates = [], sources = new Set();
  const cutoff = Date.now() - 7 * 86400000;
  for (const [code, [cents, date, provider]] of Object.entries(quotes)) {
    if (!barcode(code) || !dayPattern.test(date) || !Number.isSafeInteger(cents) || cents <= 0) continue;
    // A PriceIL change timestamp is not an attestation of today's shelf price.
    if (provider === "priceil" && Date.parse(date + "T23:59:59Z") < cutoff) continue;
    if (!file.products[code]) continue;
    rows.push([code,file.products[code],0,"","",cents,false]);
    dates.push(date);
    sources.add(provider === "priceil" ? "PriceIL" : "גרסאות לעם");
  }
  if (!rows.length) throw Error("No backup prices");
  return {key:store.key, rows, date:dates.sort()[0], source:[...sources].join(" + "),
    partial:true, checkedAt:file.day, changeOnly:sources.has("PriceIL")};
}
async function load(store, force) {
  const cached = await read("branch:" + store.key);
  const usable = cached?.key === store.key && cached.rows?.length && !cached.partial && dayPattern.test(cached.date);
  if (!force && usable && cached.stamp === store.fileStamp && Date.now() - Date.parse(cached.checkedAt) < 4 * 3600000) return cached;
  let fresh;
  try { fresh = await fullBranch(store); } catch { /* Try the separately published retailer file. */ }
  if (!fresh || fresh.date < new Date(Date.now() - 2 * 86400000).toISOString().slice(0,10)) {
    try {
      const alternate = await retailerBranch(store);
      if (!fresh || alternate.stamp >= fresh.stamp) fresh = alternate;
    } catch { /* The last complete local file may still cover this basket. */ }
  }
  if (usable && (!fresh || cached.stamp > fresh.stamp)) return {...cached, offline:true};
  if (!fresh) return emergency(store);
  await write("branch:" + store.key, fresh);
  return fresh;
}
export function loadNationalBranch(store, force = false) {
  const id = store.key;
  if (pending.has(id)) return pending.get(id);
  const prior = completed.get(id);
  if (!force && prior && Date.now() - prior.time < (prior.value.partial || prior.value.offline ? 60000 : 3600000)) {
    return Promise.resolve(prior.value);
  }
  const task = load(store, force).then(value => {
    completed.delete(id);
    completed.set(id,{time:Date.now(),value});
    if (completed.size > 14) completed.delete(completed.keys().next().value);
    return value;
  }).finally(() => pending.delete(id));
  pending.set(id, task);
  return task;
}
