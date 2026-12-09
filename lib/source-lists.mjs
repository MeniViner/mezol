import { normalizeStoredIntent } from '../sdk/shopping-intent.mjs';
import { count, digest, distinct, fields, id, requireValue } from './purchase-plan.mjs';
import { applyLegacyLists, legacyCommands } from './legacy-lists.mjs';
import { applyPrivate, privateCommands } from './private-profile.mjs';

const base = '/api/lists/v1';
export const sourceListsKey = user => 'list-library:v1:' + user.id + ':' + user.created;
const empty = () => ({revision: 0, lists: [], drafts: [], activeDraftId: null, operations: []});

function label(input, max, required = true) {
  requireValue(typeof input === 'string' && input.length <= max && (!required || input.trim()), 'Invalid text field');
  return input.trim();
}

function item(input) {
  fields(input, ['id', 'name', 'quantity', 'unit', 'note', 'category', 'productId', 'intent']);
  const unit = input.unit ?? 'piece';
  requireValue(['package', 'piece', 'g', 'kg', 'ml', 'l'].includes(unit), 'Invalid unit');
  const quantity = input.quantity ?? 1;
  const largeUnit = unit === 'kg' || unit === 'l';
  const valid = largeUnit ? /^\d+(?:\.\d{1,3})?$/.test(String(quantity)) : Number.isSafeInteger(quantity);
  requireValue(typeof quantity === 'number' && valid && quantity > 0 &&
    (largeUnit ? Math.round(quantity * 1000) : quantity) <= 999999, 'Invalid quantity');
  const productId = input.productId ?? null;
  requireValue(productId === null || (typeof productId === 'string' && /^[a-f0-9]{32}$/.test(productId)), 'Invalid product ID');
  const intent = input.intent === undefined ? undefined : normalizeStoredIntent(input.intent);
  requireValue(!intent || !productId || intent.status === 'confirmed', 'Review this commercial selection');
  return {id: id(input.id), name: label(input.name, 180), quantity, unit, productId, ...(intent && {intent}),
    note: label(input.note ?? '', 400, false), category: label(input.category ?? '', 100, false)};
}

function items(input) {
  requireValue(Array.isArray(input) && input.length <= 1000, 'A list supports up to 1,000 items');
  const rows = input.map(item);
  distinct(rows.map(row => row.id));
  return rows;
}

function identity(row) {
  // Retain numbers, percentages and punctuation. Unit, notes, private category
  // and confirmed product are part of the context of an explicit merge.
  const text = s => s.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase();
  return JSON.stringify([text(row.name), row.unit, row.productId, text(row.note), text(row.category), row.intent ?? null]);
}

function suggestions(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = identity(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row.id);
  }
  return [...groups.values()].filter(ids => ids.length > 1);
}

function find(rows, key) {
  id(key);
  const selected = rows.find(row => row.id === key);
  requireValue(selected, 'Resource not found', 404);
  return selected;
}

function freshId(rows, key) {
  id(key);
  requireValue(!rows.some(row => row.id === key), 'This identifier already exists', 409);
}

function selectedRows(list, ids) {
  requireValue(Array.isArray(ids) && ids.length > 0 && ids.length <= list.items.length, 'Invalid item selection');
  distinct(ids);
  const byId = new Map(list.items.map(row => [row.id, row]));
  return ids.map(key => {
    const row = byId.get(id(key));
    requireValue(row, 'Unknown selected item', 404);
    return row;
  });
}

function compose(library, body, revision) {
  freshId(library.drafts, body.draftId);
  requireValue(Array.isArray(body.selections) && body.selections.length <= 1000, 'Invalid sources');
  const sources = [], lines = [], listIds = [];
  for (const selection of body.selections) {
    fields(selection, ['listId', 'listRevision', 'itemIds']);
    const list = find(library.lists, selection.listId);
    requireValue(!list.archived && count(selection.listRevision) === list.revision, 'A selected list changed', 409);
    listIds.push(list.id);
    for (const original of selectedRows(list, selection.itemIds)) {
      // Source item IDs are scoped to their list. The generated checkout ID is
      // unique to this draft and cannot alias equal IDs from another list.
      const lineId = 'src-' + digest([body.draftId, list.id, original.id]);
      lines.push({...original, id: lineId});
      sources.push({lineId, listId: list.id, listName: list.name, listRevision: list.revision, item: original});
    }
  }
  distinct(listIds);
  requireValue(lines.length <= 1000, 'Too many selected items');
  const name = body.name === undefined ? undefined : label(body.name, 150);
  library.drafts.push({id: body.draftId, revision, items: lines, sources, ...(name !== undefined && {name})});
  if (body.activate !== false) library.activeDraftId = body.draftId;
}

function checkout(draft) {
  const changes = [], unresolvedUnits = [], heldIntents = [];
  for (const row of draft.items) {
    const intent = row.intent;
    if (intent) {
      let reason;
      if (intent.action !== 'add') reason = 'confirm_' + intent.action;
      else if (intent.status === 'deferred') reason = 'deferred';
      else if (intent.condition) reason = 'review_condition';
      else if (intent.reference && intent.status !== 'confirmed') reason = 'resolve_reference';
      else if (['requires_review', 'conditional'].includes(intent.status)) reason = 'needs_review';
      else if (intent.status === 'confirmed' && (!row.productId || !intent.approvalLookup || !intent.approvedReleaseId))
        reason = 'verify_selection';
      if (reason) {
        heldIntents.push({id:row.id, reason});
        continue;
      }
    }
    const unit = ({kg: 'g', l: 'ml'})[row.unit] ?? row.unit;
    if (row.productId !== null && (unit === 'piece' || unit === 'ml')) {
      unresolvedUnits.push(row.id);
      continue;
    }
    changes.push({id: row.id, name: row.name, productId: row.productId, unit,
      ...(intent?.requirements && {requirements:intent.requirements}),
      ...(intent?.approvalLookup && {approval:{lookup:intent.approvalLookup,releaseId:intent.approvedReleaseId}}),
      quantity: ['kg', 'l'].includes(row.unit) ? Math.round(row.quantity * 1000) : row.quantity});
  }
  const overLineLimit = changes.length + unresolvedUnits.length > 50;
  return {unresolvedUnits, heldIntents, overLineLimit, input: unresolvedUnits.length || overLineLimit || (heldIntents.length && !changes.length) ? null :
    {sessionId: draft.id, revision: 0, basket: {settings: {stores: []}, changes}}};
}

const commands = {
  ...legacyCommands,
  'save-list': ['listId', 'name', 'items'], 'copy-list': ['listId', 'newId', 'name'],
  'archive-list': ['listId'], 'restore-list': ['listId'], 'delete-list': ['listId'],
  'order-lists': ['listIds'], 'merge-items': ['listId', 'itemIds'],
  'compose-draft': ['draftId', 'selections', 'name', 'activate'],
  'save-draft': ['draftId', 'items', 'name', 'activate', 'create'],
  'activate-draft': ['draftId'], 'delete-draft': ['draftId'], 'undo-edit': ['sourceOperationId'],
};

function apply(action, library, body) {
  if (Object.hasOwn(legacyCommands, action)) return applyLegacyLists(library, action, body, items);
  const revision = library.revision + 1;
  if (action === 'undo-edit') {
    const undo=library.undoEdit;
    requireValue(undo && undo.sourceOperationId===id(body.sourceOperationId),'This edit is no longer available for Undo',409);
    const rows=undo.kind==='draft' ? library.drafts : library.lists;
    const current=find(rows,undo.snapshot.id);
    requireValue(current.revision===undo.appliedRevision,'The target changed. Review it before editing.',409);
    rows[rows.indexOf(current)] = {...undo.snapshot,revision};
    delete library.undoEdit;
    return;
  }
  if (['save-list','save-draft','merge-items'].includes(action)) {
    const kind=action==='save-draft'?'draft':'list';
    const source=kind==='draft' ? library.drafts.find(d=>d.id===body.draftId) : library.lists.find(l=>l.id===body.listId);
    if (source) library.undoEdit={sourceOperationId:body.operationId,kind,appliedRevision:revision,snapshot:structuredClone(source)};
    else delete library.undoEdit;
  } else if (library.undoEdit && [body.listId,body.draftId].includes(library.undoEdit.snapshot.id)) {
    delete library.undoEdit;
  }
  if (action === 'save-list') {
    const key = id(body.listId);
    const name = label(body.name, 150), rows = items(body.items);
    const list = library.lists.find(existing => existing.id === key);
    if (list) {
      requireValue(!list.archived, 'Restore the list to edit it', 409);
      Object.assign(list, {name, items: rows, revision});
    } else {
      library.lists.push({id: key, name, items: rows, revision, archived: false});
    }
    return;
  }
  if (action === 'order-lists') {
    requireValue(Array.isArray(body.listIds) && body.listIds.length === library.lists.length, 'Supply all list IDs');
    distinct(body.listIds);
    library.lists = body.listIds.map(key => find(library.lists, key));
    return;
  }
  if (action === 'compose-draft' || action === 'save-draft') {
    requireValue(body.activate === undefined || typeof body.activate === 'boolean', 'Invalid draft activation');
  }
  if (action === 'compose-draft') return compose(library, body, revision);
  if (action === 'save-draft') {
    requireValue(body.create === undefined || typeof body.create === 'boolean', 'Invalid draft creation');
    const name = body.name === undefined ? undefined : label(body.name, 150);
    const next = {items: items(body.items), revision, ...(name !== undefined && {name})};
    if (body.create) {
      freshId(library.drafts, body.draftId);
      library.drafts.push({id: body.draftId, sources: [], ...next});
    } else {
      Object.assign(find(library.drafts, body.draftId), next);
    }
    if (body.activate) library.activeDraftId = body.draftId;
    return;
  }
  if (action.endsWith('-draft')) {
    const draft = find(library.drafts, body.draftId);
    if (action === 'activate-draft') library.activeDraftId = draft.id;
    if (action === 'delete-draft') {
      library.drafts = library.drafts.filter(other => other.id !== draft.id);
      if (library.activeDraftId === draft.id) library.activeDraftId = null;
    }
    return;
  }

  const list = find(library.lists, body.listId);
  if (action === 'copy-list') {
    freshId(library.lists, body.newId);
    library.lists.push({...structuredClone(list), id: body.newId, name: label(body.name, 150), archived: false, revision});
  } else if (action === 'archive-list' || action === 'restore-list') {
    const archived = action === 'archive-list';
    requireValue(list.archived !== archived, 'This list is already in that state', 409);
    Object.assign(list, {archived, revision});
  } else if (action === 'delete-list') {
    library.lists = library.lists.filter(other => other.id !== list.id);
  } else if (action === 'merge-items') {
    requireValue(!list.archived, 'Restore the list to edit it', 409);
    const rows = selectedRows(list, body.itemIds);
    const [target] = rows;
    requireValue(rows.length >= 2 && rows.every(row => identity(row) === identity(target)), 'Only matching needs can merge', 409);
    const multiplier = ['kg', 'l'].includes(target.unit) ? 1000 : 1;
    const quantity = rows.reduce((total, row) => total + Math.round(row.quantity * multiplier), 0) / multiplier;
    const merged = item({...target, quantity});
    const removed = new Set(body.itemIds.slice(1));
    list.items = list.items.filter(row => !removed.has(row.id)).map(row => row.id === merged.id ? merged : row);
    list.revision = revision;
  }
}

function index(library) {
  const candidate=library.undoEdit;
  const collection=candidate?.kind==='draft' ? library.drafts : library.lists;
  const undo=candidate && collection.find(row=>row.id===candidate.snapshot.id)?.revision===candidate.appliedRevision ? candidate : null;
  return {revision: library.revision, activeDraftId: library.activeDraftId,
    ...(undo && {undoable:{kind:undo.kind,id:undo.snapshot.id,sourceOperationId:undo.sourceOperationId,appliedRevision:undo.appliedRevision}}),
    lists: library.lists.map(({id, name, revision, archived, items}) => ({id, name, revision, archived, count: items.length})),
    drafts: library.drafts.map(({id, name, revision, items}) => ({id, ...(name !== undefined && {name}), revision, count: items.length}))};
}

export function sourceListService(store) {
  async function load(user) {
    const library = await store.get(sourceListsKey(user));
    requireValue(!library?.deleted, 'List library was deleted', 410);
    return library;
  }
  async function read(user, kind, key) {
    const library = await load(user) ?? empty();
    if (kind === 'index') return index(library);
    if (kind === 'list') {
      const list = find(library.lists, key);
      return {...list, duplicateSuggestions: suggestions(list.items)};
    }
    const draft = find(library.drafts, key);
    return {...draft, checkout: checkout(draft)};
  }
  async function write(user, action, input, context) {
    const privateAction=Object.hasOwn(privateCommands,action);
    requireValue(privateAction ? context : Object.hasOwn(commands,action),'Unknown command');
    const keys=privateAction ? privateCommands[action] : commands[action];
    fields(input, ['revision', 'operationId', ...keys]);
    const operationId = id(input.operationId);
    const expected = count(input.revision);
    const hash = digest([action, input]);
    for (let attempt = 0; attempt < 4; attempt++) {
      const previous = await load(user);
      const next = structuredClone(previous ?? empty());
      const prior = next.operations.find(op => op.id === operationId);
      if (prior) {
        requireValue(prior.hash === hash, 'This operation ID belongs to a different request', 409);
        return {replayed: true, appliedRevision: prior.revision, ...index(next)};
      }
      requireValue(expected === next.revision, 'The library changed. Refresh before editing.', 409);
      const changed=privateAction ? applyPrivate(next,action,input,context,items) : apply(action, next, input);
      if (changed === false) {
        return {replayed:true, appliedRevision:next.revision, ...index(next)};
      }
      next.revision++;
      // An old retry outside the window still has an obsolete base revision
      // and cannot apply twice. Keep private item text out of the replay log.
      next.operations = [...next.operations.slice(-255), {id: operationId, hash, revision: next.revision}];
      if (await store.setIfCurrent(sourceListsKey(user), previous, next, user)) {
        return {replayed: false, appliedRevision: next.revision, ...index(next)};
      }
    }
    throw Object.assign(new Error('Please retry the list change'), {status: 409});
  }
  return {read, write};
}

export function sourceListRoutes(store, readJson) {
  const service = sourceListService(store);
  const routes = {['GET ' + base + '/index']: (url, req, res, me) => service.read(me, 'index')};
  for (const kind of ['list', 'draft']) {
    routes['GET ' + base + '/' + kind] = (url, req, res, me) => service.read(me, kind, url.searchParams.get('id'));
  }
  for (const action of Object.keys(commands)) {
    routes['POST ' + base + '/' + action] = async (url, req, res, me) => service.write(me, action, await readJson(req, 320_000));
  }
  return routes;
}
