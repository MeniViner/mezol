import { createHash } from 'node:crypto';
import { firestoreTransport, noStore } from './firestore-service.mjs';

const recordKey = /^(list-library|purchases):v1:(firebase:[A-Za-z0-9_-]{43}):([1-9][0-9]{0,15})$/;
const blockBytes = 480 * 1024;
const inlineBytes = 640 * 1024;
const maxBlocks = 12;
const maxCommitBytes = 8_000_000;
const maxDailyOperations = 4_000;
const hash = value => createHash('sha256').update(value).digest('base64url');
const full = () => Object.assign(new Error('Private storage record exceeds the atomic write budget'), {status: 507});
const conflict = status => ['ABORTED','FAILED_PRECONDITION','ALREADY_EXISTS'].includes(status);
const empty = { value: null, head: { blocks: 0 }, bodies: [] };

function layout(value) {
  const json = JSON.stringify(value);
  const inline = JSON.stringify({ version: 1, blocks: 0, value });
  if (Buffer.byteLength(inline) <= inlineBytes) return { head: inline, bodies: [] };
  const buffer = Buffer.from(json);
  const count = Math.ceil(buffer.length / blockBytes);
  if (count > maxBlocks) throw full();
  const bodies = Array.from({length: count}, (_, index) =>
    buffer.subarray(index * blockBytes, (index + 1) * blockBytes).toString('base64'));
  return { head: JSON.stringify({version: 1, blocks: count, hash: hash(buffer)}), bodies };
}

function bodyOf(document, expectedName) {
  const fields = document?.fields;
  if (document?.name !== expectedName || typeof document.updateTime !== 'string' ||
      fields?.schema?.integerValue !== '1' || typeof fields.body?.stringValue !== 'string') throw noStore();
  return fields.body.stringValue;
}

function makeAddress(root, key) {
  if (!recordKey.test(key)) throw new Error('Unknown private Firebase record');
  return root + '/trip-mz-' + createHash('sha256').update(key).digest('hex');
}

function precondition(record) {
  return record.updateTime ? {updateTime: record.updateTime} : {exists: false};
}

export function firestorePrivateStore(env, options = {}) {
  const dailyOperations = Number(env.MEZOL_FIRESTORE_PRIVATE_DAILY_OPERATIONS ?? 800);
  if (!Number.isSafeInteger(dailyOperations) || dailyOperations < 1 || dailyOperations > maxDailyOperations)
    throw new Error('Invalid private Firestore operation budget');
  const transport = firestoreTransport(env, dailyOperations, options);
  const folder = '/households/' + transport.uid + '/trips';

  async function read(address, includeValue = true) {
    const name = transport.documents + address;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { status, data } = await transport.request(address);
      if (status === 404 && data?.error?.status === 'NOT_FOUND') return empty;
      if (status !== 200) throw noStore();
      let head;
      try { head = JSON.parse(bodyOf(data, name)); }
      catch { throw noStore(); }
      if (head?.version !== 1 || !Number.isInteger(head.blocks) ||
          head.blocks < 0 || head.blocks > maxBlocks ||
          (head.blocks ? !/^[A-Za-z0-9_-]{43}$/.test(head.hash ?? '') : !Object.hasOwn(head, 'value')))
        throw noStore();
      if (!head.blocks || !includeValue) return { value: head.value, updateTime: data.updateTime, head, bodies: [] };
      const names = Array.from({length: head.blocks}, (_, index) => name + '-' + index);
      const blocks = await transport.request(':batchGet', {
        method: 'POST', body: JSON.stringify({documents: names}),
      }, names.length);
      if (blocks.status !== 200 || !Array.isArray(blocks.data)) throw noStore();
      const byName = new Map(blocks.data.filter(row => row.found).map(row => [row.found.name, row.found]));
      // A concurrent commit can change these documents between the two reads.
      // A complete content digest keeps mixed generations out of responses.
      if (names.some(key => !byName.has(key))) continue;
      const bodies = names.map(key => bodyOf(byName.get(key), key));
      const buffer = Buffer.concat(bodies.map(body => Buffer.from(body, 'base64')));
      if (buffer.length > maxBlocks * blockBytes || hash(buffer) !== head.hash) continue;
      let value;
      try { value = JSON.parse(buffer.toString('utf8')); }
      catch { throw noStore(); }
      return {value, updateTime: data.updateTime, head, bodies};
    }
    throw noStore();
  }

  function update(address, body, currentDocument) {
    return {update: {name: transport.documents + address,
      fields: {schema: {integerValue: '1'}, body: {stringValue: body}}},
      ...(currentDocument && {currentDocument})};
  }

  function changes(address, prior, replacement) {
    const next = layout(replacement);
    const writes = [update(address, next.head, precondition(prior))];
    next.bodies.forEach((body, index) => {
      if (body !== prior.bodies[index]) writes.push(update(address + '-' + index, body));
    });
    // The service identity can update ordinary trip documents. Replacing
    // retired blocks with empty markers removes their bodies atomically.
    for (let index = next.bodies.length; index < prior.head.blocks; index++)
      writes.push(update(address + '-' + index, '-'));
    return writes;
  }

  async function commit(writes) {
    const body = JSON.stringify({writes});
    if (Buffer.byteLength(body) > maxCommitBytes) throw full();
    // The existing owner rules check the service account's closure marker on writes.
    const result = await transport.request(':commit', {method:'POST', body}, writes.length + 1);
    if (result.status === 200) return true;
    if (conflict(result.data?.error?.status)) return false;
    throw noStore();
  }

  return {
    kind: 'firestore-private',
    probe: async () => {
      const response = await transport.request(folder + '/trip-mezol-private-readiness');
      if (response.status !== 200 && !(response.status === 404 && response.data?.error?.status === 'NOT_FOUND')) throw noStore();
    },
    get: async key => (await read(makeAddress(folder, key))).value,
    async setIfCurrent(key, previous, value, user) {
      const matched = recordKey.exec(key);
      if (user?.provider !== 'firebase' || !matched || matched[2] !== user.id || Number(matched[3]) !== user.created)
        return false;
      const address = makeAddress(folder, key);
      const prior = await read(address);
      if (prior.value?.deleted || JSON.stringify(prior.value) !== JSON.stringify(previous)) return false;
      const writes = changes(address, prior, value);
      return commit(writes);
    },
    async erasePrivateDocuments(keys) {
      const domains = Array.isArray(keys) ? keys.map(key => recordKey.exec(key)) : [];
      if (domains.length !== 2 || !domains[0] || !domains[1] || domains[0][1] === domains[1][1] ||
          domains[0][2] !== domains[1][2] || domains[0][3] !== domains[1][3])
        throw new Error('Private erasure requires both records for one identity');
      const addresses = keys.map(key => makeAddress(folder, key));
      for (let attempt = 0; attempt < 3; attempt++) {
        const records = await Promise.all(addresses.map(address => read(address, false)));
        const writes = addresses.flatMap((address, index) => changes(address, records[index], {deleted: true}));
        if (await commit(writes)) return;
      }
      throw Object.assign(new Error('Please retry the private storage update'), {status: 409});
    },
  };
}
