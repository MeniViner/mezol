import type { openOfflineShopping } from '../../../sdk/client.mjs';
import type { Api } from '../api';
import { itemFromWire, readRemoteLibrary, remoteListCommand, type Draft, type RemoteLibrary } from '../library';
import type { components } from '../contract';

type ListItem = components['schemas']['ListItem'];
type Device = Awaited<ReturnType<Awaited<ReturnType<typeof openOfflineShopping>>['activate']>>;
type PendingOperation = { operationId: string; action: string; payload: unknown; status: string };
type Record = { state: unknown; blocked: boolean; localRevision: number; queue: PendingOperation[] };
type Undo = { operationId: string; kind: 'list' | 'draft'; row: Draft };

export type ListSync = {
  status: 'ready' | 'cached' | 'unavailable' | 'pending' | 'retryable' | 'conflict' | 'rejected' | 'permission_denied';
  pendingCount: number;
};
export type ListProjection = { view: RemoteLibrary; undo?: Undo };
type SourceSelection = { listId: string; listRevision: number; itemIds: string[] };

export type ListChange =
  | { action: 'save-list'; body: { listId: string; name: string; items: ListItem[] } }
  | { action: 'save-draft'; body: { draftId: string; name?: string; items: ListItem[]; create?: true; activate?: true } }
  | { action: 'compose-draft'; body: { draftId: string; selections: SourceSelection[] } }
  | { action: 'archive-list' | 'restore-list' | 'delete-list'; body: { listId: string } }
  | { action: 'undo-edit'; body: { sourceOperationId: string } };

export const listContext = 'account-list-library';
const conflict = () => Object.assign(new Error('The account lists changed; review the latest version'), {status: 409});
export const unavailableList = { status: 'unavailable', pendingCount: 0 } satisfies ListSync;

function readState(record: Record) {
  return (record.state as ListProjection | null) ?? null;
}

function recordStatus(record: Record, fallback: ListSync['status']): ListSync {
  const status = record.queue[0]?.status;
  return {
    status: record.blocked ? 'permission_denied' : status === 'conflict' || status === 'rejected' ? status :
      record.queue.length ? (fallback === 'retryable' ? 'retryable' : 'pending') :
        readState(record) ? (fallback === 'ready' ? 'ready' : 'cached') : 'unavailable',
    pendingCount: record.queue.length,
  };
}

export async function readAccountLists(device: Device, status: ListSync['status'] = 'cached') {
  const record = await device.read(listContext);
  return { view: readState(record)?.view, sync: recordStatus(record, status) };
}

async function composedId(draftId: string, sourceId: string, itemId: string) {
  // Keep child operation IDs stable already in the offline projection.
  const bytes = new TextEncoder().encode(JSON.stringify([draftId, sourceId, itemId]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return 'src-' + Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
}

export async function projectListChange(current: ListProjection, change: ListChange, operationId: string): Promise<ListProjection> {
  const view = structuredClone(current.view);
  const revision = view.index.revision + 1;
  let undo = current.undo;
  let undoable = view.index.undoable;

  function upsert(kind: 'list' | 'draft', row: Draft) {
    const rows = kind === 'list' ? view.lists : view.drafts;
    const index = rows.findIndex(entry => entry.id === row.id);
    const prior = rows[index];
    if (prior) {
      rows[index] = row;
      undo = { kind, operationId, row: prior };
      undoable = { kind, id: row.id, sourceOperationId: operationId, appliedRevision: revision };
    } else {
      rows.push(row);
      undo = undefined;
      undoable = undefined;
    }
  }

  switch (change.action) {
    case 'save-list': {
      const { listId, name, items } = change.body;
      const old = view.lists.find(row => row.id === listId);
      if (old?.archived) throw conflict();
      upsert('list', { id: listId, name: name.trim(), items: items.map(itemFromWire), revision, archived: false });
      break;
    }
    case 'save-draft': {
      const { draftId, name, items, create, activate } = change.body;
      const old = view.drafts.find(row => row.id === draftId);
      if (create ? old : !old) throw conflict();
      upsert('draft', { id: draftId, name: name?.trim() ?? old?.name ?? 'קנייה שבועית', items: items.map(itemFromWire), revision });
      if (activate) view.activeDraftId = draftId;
      break;
    }
    case 'compose-draft': {
      const { draftId, selections } = change.body;
      if (view.drafts.some(row => row.id === draftId)) throw conflict();
      const groups = await Promise.all(selections.map(async ({listId, listRevision, itemIds}) => {
        const source = view.lists.find(row => row.id === listId && !row.archived && row.revision === listRevision);
        if (!source) throw conflict();
        return Promise.all(itemIds.map(async id => {
          const item = source.items.find(row => row.id === id);
          if (!item) throw conflict();
          return {...item, id: await composedId(draftId, listId, id)};
        }));
      }));
      view.drafts.push({ id: draftId, name: 'קנייה שבועית', items: groups.flat(), revision });
      view.activeDraftId = draftId;
      break;
    }
    case 'undo-edit': {
      if (undoable?.sourceOperationId !== change.body.sourceOperationId)
        throw conflict();
      if (undo?.operationId === undoable.sourceOperationId) {
        const rows = undo.kind === 'list' ? view.lists : view.drafts;
        const index = rows.findIndex(row => row.id === undo?.row.id && row.revision === undoable?.appliedRevision);
        if (index < 0) throw conflict();
        rows[index] = { ...undo.row, revision };
      }
      // For an undo originating elsewhere, wait for synchronization to show the prior contents.
      undo = undefined;
      undoable = undefined;
      break;
    }
    default: {
      const { listId } = change.body;
      const index = view.lists.findIndex(row => row.id === listId);
      if (index < 0) throw conflict();
      if (change.action === 'delete-list') view.lists.splice(index, 1);
      else {
        const archived = change.action === 'archive-list';
        if (!!view.lists[index].archived === archived) throw conflict();
        view.lists[index] = { ...view.lists[index], archived, revision };
      }
      if (undoable?.id === listId) {
        undo = undefined;
        undoable = undefined;
      }
    }
  }

  view.index = {
    revision, activeDraftId: view.activeDraftId,
    lists: view.lists.map(row => ({id:row.id, name:row.name, revision:row.revision!, archived:!!row.archived, count:row.items.length})),
    drafts: view.drafts.map(row => ({id:row.id, name:row.name, revision:row.revision!, count:row.items.length})),
    ...(undoable && { undoable }),
  };
  return { view, undo };
}

export async function queueAccountListChange(device: Device, expectedRevision: number, change: ListChange) {
  const record = await device.read(listContext);
  const state = readState(record);
  if (record.blocked || !state) throw Object.assign(new Error('Account lists are unavailable'), { status: record.blocked ? 403 : 0 });
  if (state.view.index.revision !== expectedRevision || record.queue.some((op: PendingOperation) => op.status !== 'pending')) throw conflict();
  const operationId = crypto.randomUUID();
  const next = await projectListChange(state, change, operationId);
  await device.commit(listContext, {
    localRevision: record.localRevision, operationId, action: change.action,
    payload: { revision: state.view.index.revision, body: change.body }, state: next,
  });
}

type Wire = { revision: number; body: ListChange['body'] };

export async function reconcileAccountLists(device: Device, api: Api, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const initial = await device.read(listContext);
  if (initial.blocked) {
    const view = await readRemoteLibrary(api, signal);
    signal?.throwIfAborted();
    await device.reauthorize(listContext, initial.localRevision, {view});
    return readAccountLists(device, 'ready');
  }
  const result = await device.flush(listContext, async (operation: PendingOperation) => {
    signal?.throwIfAborted();
    const { revision, body } = operation.payload as Wire;
    const reply = await remoteListCommand(api, { revision }, operation.action as ListChange['action'],
      body, operation.operationId, signal);
    if (reply.appliedRevision !== revision + 1 || reply.revision < reply.appliedRevision) {
      throw Object.assign(new Error('List acknowledgement does not match the queued revision'), { status: 502 });
    }
    return { scope: device.scope, context: listContext, operationId: operation.operationId, revision: reply.appliedRevision };
  });
  signal?.throwIfAborted();
  if (result.status === 'authentication_required') throw Object.assign(new Error('Sign in again to synchronize the lists'), { status: 401 });
  if (result.status === 'permission_denied' || result.status === 'conflict' || result.status === 'rejected'
      || result.status === 'pending' || result.status === 'retryable') {
    return readAccountLists(device, result.status);
  }
  const record = await device.read(listContext);
  // Another tab may have added an operation after the previous queue drained.
  if (record.queue.length) return readAccountLists(device);
  const view = await readRemoteLibrary(api, signal);
  const earlier = readState(record)?.undo;
  const undo = view.index.undoable?.sourceOperationId === earlier?.operationId ? earlier : undefined;
  signal?.throwIfAborted();
  await device.commit(listContext, {
    localRevision: record.localRevision, operationId: crypto.randomUUID(), action: 'read-verified-list',
    payload: {revision: view.index.revision}, state: { view, undo }, localOnly: true,
  });
  return readAccountLists(device, 'ready');
}

export async function discardAccountListConflict(device: Device, api: Api) {
  let record = await device.read(listContext);
  if (record.blocked || !['conflict','rejected'].includes(record.queue[0]?.status ?? '')) throw conflict();
  const view = await readRemoteLibrary(api);
  while (record.queue.length) {
    const first = record.queue[0];
    if (first.status !== 'conflict' && first.status !== 'rejected') throw conflict();
    await device.resolve(listContext, {
      localRevision: record.localRevision, operationId: first.operationId, state: { view }, replacement: undefined,
    });
    record = await device.read(listContext);
  }
  return readAccountLists(device, 'ready');
}
