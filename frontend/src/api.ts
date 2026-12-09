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

// The shared SDK already exposes a numeric Retry-After on HTTP errors.
async function fetchWithRetryAfter(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init);
  if (response.status !== 429 && response.status !== 503) return response;
  const header = response.headers.get('retry-after');
  if (!header || /^\d+$/.test(header)) return response;
  const deadline = Date.parse(header);
  if (!Number.isFinite(deadline)) return response;
  const serverTime = Date.parse(response.headers.get('date') ?? '');
  const delay = Math.max(0, Math.ceil((deadline - (Number.isFinite(serverTime) ? serverTime : Date.now())) / 1000));
  const headers = new Headers(response.headers);
  headers.set('retry-after', String(Math.min(99_999, delay)));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function regionalPrivateRequests() {
  let active = 0;
  const waiting: (() => void)[] = [];
  // The regional service admits three concurrent private requests across accounts.
  // Leave room for another tab or an account operation already in flight.
  return async <T>(request: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (active < 2) active += 1;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try {
      signal?.throwIfAborted();
      return await request();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

export function makeApi(
  dataMode: DataMode, token: () => Promise<string | null>, integration?: IntegrationSession, publicApiOrigin?: string,
): Api {
  const guestOrigin = dataMode === 'online' && !integration ? publicApiOrigin : undefined;
  const options = {
    token,
    origin: integration?.origin ?? guestOrigin ?? location.origin,
    integrationKey: integration?.key,
    publicApi: Boolean(guestOrigin),
    fetcher: fetchWithRetryAfter,
  };
  const client = createMeZolClient(options);
  const privateRequest = regionalPrivateRequests();
  async function readRegional(...args: Parameters<Api['read']>) {
    const signal = args[3]?.signal;
    const read = () => privateRequest(() => client.read(...args), signal);
    try {
      return await read();
    } catch (reason) {
      const error = reason as MeZolError & { retryAfterSeconds?: number };
      const delay = error?.retryAfterSeconds;
      if (error?.status !== 429 || delay == null || delay < 0 || delay > 5 || signal?.aborted) throw reason;
      // Retry one transient busy response. Leave longer account limits and writes to the caller.
      await new Promise(resolve => setTimeout(resolve, delay * 1000));
      return read();
    }
  }
  return {
    ...client,
    ...(guestOrigin && {
      read: readRegional,
      mutate: (...args: Parameters<Api['mutate']>) => privateRequest(() => client.mutate(...args), args[3]?.signal),
      erasePrivateData: (input: Parameters<Api['erasePrivateData']>[0]) => privateRequest(() => client.erasePrivateData(input)),
    }),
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
