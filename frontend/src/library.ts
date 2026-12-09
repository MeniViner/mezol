import type { Api } from './api';
import type { components } from './contract';

type Schemas = components['schemas'];
export type Need = {
  id: string;
  name: string;
  quantity: number;
  unit: 'package' | 'piece' | 'g' | 'kg' | 'ml' | 'l';
  productId?: string | null;
  note?: string;
  category?: string;
  intent?: unknown;
  kind?: 'exact' | 'flexible' | 'unresolved' | 'conditional';
  condition?: unknown;
  barcode?: string;
  requirements?: Record<string, unknown>;
  approval?: { lookup: Record<string, unknown>; releaseId: string };
  packageTarget?: { unit: 'g' | 'ml' | 'piece'; quantity: number; allowExcess: boolean };
};
export type Draft = { id: string; name: string; items: Need[]; archived?: boolean; revision?: number };
export type LibraryView = { lists: Draft[]; drafts: Draft[]; activeDraftId: string | null };
export type RemoteLibrary = LibraryView & { index: Schemas['ListIndex'] };
export const emptyLibrary: LibraryView = { lists: [], drafts: [], activeDraftId: null };

export function itemFromWire(item: Schemas['ListItem']): Need {
  const intent = item.intent;
  return {
    ...item,
    quantity: item.quantity ?? 1,
    unit: item.unit ?? 'piece',
    kind: intent?.condition ? 'conditional' : item.productId ? 'exact' :
      intent && !['open', 'flexible', 'confirmed'].includes(intent.status ?? '') ? 'unresolved' : 'flexible',
    condition: intent?.condition,
    requirements: intent?.requirements,
    approval: intent?.approvalLookup && intent.approvedReleaseId
      ? { lookup: intent.approvalLookup, releaseId: intent.approvedReleaseId } : undefined,
  };
}

export function itemToWire(item: Need): Schemas['ListItem'] {
  const intent = item.intent as Schemas['StoredIntent'] | undefined;
  return {
    id: item.id,
    name: item.name,
    quantity: item.quantity,
    unit: item.unit,
    productId: item.productId ?? null,
    note: item.note,
    category: item.category,
    intent,
  };
}

export async function readRemoteLibrary(api: Api, signal?: AbortSignal): Promise<RemoteLibrary> {
  const index = await api.read<Schemas['ListIndex']>('lists', 'index', {}, { signal });
  const lists: Draft[] = [];
  const drafts: Draft[] = [];
  // Bound simultaneous requests. The list index supplies IDs and versions, not private line bodies.
  for (const chunk of [index.lists, index.drafts]) {
    const saved = chunk === index.lists;
    for (let offset = 0; offset < chunk.length; offset += 4) {
      const details = await Promise.all(chunk.slice(offset, offset + 4).map(async summary => {
        const detail = await api.read<Schemas['ListDetail'] | Schemas['DraftDetail']>(
          'lists', saved ? 'list' : 'draft', { id: summary.id }, { signal },
        );
        if (summary.revision !== detail.revision) throw Object.assign(new Error('Library changed'), { status: 409 });
        return {
          id: detail.id,
          name: typeof detail.name === 'string' ? detail.name : 'קנייה שבועית',
          items: detail.items.map(itemFromWire),
          revision: detail.revision,
          archived: detail.archived === true,
        };
      }));
      (saved ? lists : drafts).push(...details);
    }
  }
  return { lists, drafts, activeDraftId: index.activeDraftId, index };
}

export type ListAction =
  | 'save-list' | 'compose-draft' | 'save-draft' | 'activate-draft'
  | 'archive-list' | 'restore-list' | 'delete-list' | 'order-lists'
  | 'copy-list' | 'delete-draft' | 'merge-items' | 'undo-edit';

export function remoteListCommand(api: Api, index: Pick<RemoteLibrary['index'], 'revision'>, action: ListAction, body: object,
  operationId: string, signal?: AbortSignal) {
  return api.mutate<Schemas['ListMutation']>('lists', action, { revision: index.revision, operationId, ...body }, { signal });
}
