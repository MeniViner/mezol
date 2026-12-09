import { createMeZolClient, MeZolError } from '../../sdk/client.mjs';
import type { components } from './contract';

type Schemas = components['schemas'];
export type ServingRequest = Schemas['ServingRequest'];
export type ServingReply = Schemas['ServingReply'] & { delivery?: { mode: 'cached' | 'server'; saved_at?: string } };
type ReadOperations = {
  lists: 'index' | 'list' | 'draft';
  purchases: 'session' | 'history' | 'plan';
  account: 'profile' | 'suggestions' | 'export' | 'planning-context' | 'guest-history' | 'private-data';
};
type WriteOperations = {
  lists: 'save-list' | 'copy-list' | 'archive-list' | 'restore-list' | 'delete-list' | 'order-lists' | 'merge-items' | 'compose-draft' | 'save-draft' | 'activate-draft' | 'delete-draft' | 'import-legacy' | 'undo-legacy' | 'undo-edit';
  purchases: 'preview' | 'confirm' | 'close-stop' | 'finish' | 'collect' | 'observe-shelf' | 'undo' | 'restore';
  account: 'consents' | 'preference' | 'remove-preference' | 'stores' | 'loyalty' | 'notifications' | 'reset-learning' | 'dismiss-notice' | 'feedback' | 'apply-recurring' | 'record-order' | 'department-order' | 'measure-journey' | 'import-guest' | 'check-offers' | 'restore-guest-purchase' | 'adopt-guest-preference';
};
type Options = { signal?: AbortSignal };
export type Api = {
  catalog<T = ServingReply>(request: ServingRequest, options?: Options & { fallbackRelease?: string }): Promise<T>;
  image(request: { product_id?: string; gtin?: string; category?: string }, options?: Options): Promise<Schemas['ImageReply']>;
  travel<T = unknown>(request: Record<string, unknown>, options?: Options): Promise<T>;
  read<T = unknown, D extends keyof ReadOperations = keyof ReadOperations>(domain: D, action: ReadOperations[NoInfer<D>], query?: Record<string, string>, options?: Options): Promise<T>;
  mutate<T = unknown, D extends keyof WriteOperations = keyof WriteOperations>(domain: D, action: WriteOperations[NoInfer<D>], body: object, options?: Options): Promise<T>;
  erasePrivateData(input: { confirm: 'erase-private-shopping-data'; scope: string }): Promise<unknown>;
  contract(options?: Options): Promise<unknown>;
  clearCache(): void;
};

export type DataMode = 'online' | 'fixture';

export type IntegrationSession = { origin: string; key: string };

export function makeApi(dataMode: DataMode, token: () => Promise<string | null>, integration?: IntegrationSession): Api {
  const options = {
    token,
    origin: integration?.origin ?? location.origin,
    integrationKey: integration?.key,
  };
  const client = createMeZolClient(options);
  return {
    ...client,
    async catalog<T = ServingReply>(request: ServingRequest, options?: Options & { fallbackRelease?: string }) {
      const reply = await client.catalog(request, options);
      const expectedKind = dataMode === 'fixture' ? 'synthetic_fixture' : 'retailer_snapshot';
      if (reply.source_context?.kind !== expectedKind) {
        throw new MeZolError(502, 'data_mode_mismatch', 'Unexpected serving data source');
      }
      return reply as T;
    },
  } as Api;
}
