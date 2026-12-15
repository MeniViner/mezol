export { parseShoppingText, referenceSuggestions } from './shopping-intent.mjs';
export { promotionCondition, promotionNotices, suggestDepartmentOrder } from './shopping-signals.mjs';
export { localJourneyMetrics } from './journey-metrics.mjs';
export { assessTravelOptions } from './route-costs.mjs';
export {
  discoveryChoices,
  comparisonScope,
  clarificationQueue,
  chooseNeed,
  shoppingScanSession,
} from './shopping-choices.mjs';

export { openOfflineShopping } from './offline-shopping.mjs';
export { guestLibrary } from './guest-library.mjs';
export { householdClient } from './household.mjs';
export { offlineAccount } from './account-sync.mjs';
export { offlineVisit } from './visit-sync.mjs';

export class MeZolError extends Error {
  constructor(status, code, detail) {
    super(detail || code);
    this.name = 'MeZolError';
    this.status = status;
    this.code = code;
  }
}
const publicCatalogReads = new Set(['search', 'discover', 'barcode', 'regions', 'stores']);
const releaseId = /^[a-f0-9]{64}$/;
const buildSha = /^[a-f0-9]{40}$/;
const imageDigest = /^sha256:[a-f0-9]{64}$/;

function validateServingRelease(request, value) {
  const review = value?.state === 'review_release';
  const unknownPlanRelease = request.operation === 'plan_basket' && review && value.release_id === null;
  const expected = request.operation === 'resolve_intent' ? request.approval?.release_id : request.release_id;
  if (value?.schema_version !== 1 ||
      (!unknownPlanRelease && (typeof value.release_id !== 'string' || !releaseId.test(value.release_id))) ||
      (expected !== undefined && value.release_id !== expected && !review) ||
      ('data_release' in value && (unknownPlanRelease || value.data_release !== value.release_id)) ||
      ('build_sha' in value && (typeof value.build_sha !== 'string' || !buildSha.test(value.build_sha))) ||
      ('image_digest' in value && (typeof value.image_digest !== 'string' || !imageDigest.test(value.image_digest))) ||
      (request.operation === 'resolve_intent' && value.quote != null &&
        (review || value.quote.schema_version !== 1 || value.quote.release_id !== value.release_id))) {
    throw new MeZolError(502, 'incompatible_contract');
  }
}
const writes = {
  account:
    'consents preference remove-preference stores loyalty notifications reset-learning dismiss-notice feedback apply-recurring record-order department-order measure-journey import-guest check-offers restore-guest-purchase adopt-guest-preference'.split(
      ' ',
    ),
  purchases: 'preview confirm close-stop finish collect observe-shelf undo restore'.split(' '),
  lists:
    'save-list copy-list archive-list restore-list delete-list order-lists merge-items compose-draft save-draft activate-draft delete-draft import-legacy undo-legacy undo-edit'.split(
      ' ',
    ),
};
const readActions = {
  lists: new Set(['index', 'list', 'draft']),
  purchases: new Set(['session', 'history', 'plan']),
  account: new Set(['profile', 'suggestions', 'export', 'planning-context', 'guest-history', 'private-data']),
};
function stable(value) {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}
function apiError(status, data) {
  const fallback = {
    400: 'invalid_request',
    401: 'authentication_required',
    403: 'forbidden',
    404: 'not_found',
    409: 'conflict',
    410: 'erased',
    413: 'request_too_large',
    415: 'unsupported_media_type',
    422: 'collection_limit',
    429: 'rate_limited',
    507: 'private_storage_full',
  };
  return new MeZolError(status, data?.error || fallback[status] || 'unavailable', data?.message);
}

// Instantiate once for the current account. cacheEntries keeps only bounded public
// discovery responses in memory. Prices, purchases and authorizations are never replayed locally.
export function createMeZolClient({
  origin = globalThis.location?.origin,
  token,
  fetcher = globalThis.fetch,
  cacheEntries = 24,
  mutualTls = false,
  integrationKey,
  publicApi = false,
  clock = Date.now,
} = {}) {
  const base = new URL(origin);
  if (integrationKey !== undefined &&
      (typeof integrationKey !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(integrationKey) || base.protocol !== 'https:' || mutualTls))
    throw new TypeError('Expected a restricted HTTPS integration key');
  if (typeof publicApi !== 'boolean' || (publicApi && (base.protocol !== 'https:' ||
      integrationKey !== undefined || mutualTls || origin !== base.origin)))
    throw new TypeError('Expected an approved public API HTTPS origin');
  if (
    base.username ||
    base.password ||
    !['http:', 'https:'].includes(base.protocol) ||
    (!publicApi && !integrationKey && globalThis.location?.origin && globalThis.location.origin !== base.origin)
  )
    throw new TypeError('Expected the same API origin');
  if (typeof mutualTls !== 'boolean' || (mutualTls && base.protocol !== 'https:'))
    throw new TypeError('Mutual TLS requires an HTTPS API origin');
  if (!Number.isSafeInteger(cacheEntries) || cacheEntries < 0 || cacheEntries > 100)
    throw new TypeError('Invalid cache bound');
  const cache = new Map();
  async function call(path, { body, privateData = false, useBearer = privateData, signal, method } = {}) {
    const headers = { accept: 'application/json' };
    if (integrationKey) headers['x-mezol-integration-key'] = integrationKey;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (useBearer && token) {
      const current = await token();
      if (!current && privateData) throw apiError(401);
      if (current) headers.authorization = 'Bearer ' + current;
    }
    let response;
    try {
      response = await fetcher(new URL(path, base.origin), {
        headers,
        credentials: !publicApi && !integrationKey && (privateData || mutualTls) ? 'same-origin' : 'omit',
        redirect: 'error',
        method: method || (body === undefined ? 'GET' : 'POST'),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(12000),
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new MeZolError(0, 'network_unavailable');
    }
    let value;
    try {
      value = await response.json();
    } catch {
      throw apiError(response.ok ? 502 : response.status);
    }
    if (!response.ok) {
      const error = apiError(response.status, value);
      const retry = response.headers?.get('retry-after');
      if (/^\d{1,5}$/.test(retry)) error.retryAfterSeconds = Number(retry);
      throw error;
    }
    if (privateData && (value?.success !== true || !Object.hasOwn(value, 'data')))
      throw new MeZolError(502, 'incompatible_contract');
    return privateData ? value.data : value;
  }
  async function catalog(request, { fallbackRelease, signal } = {}) {
    const cacheable = cacheEntries > 0 && publicCatalogReads.has(request.operation);
    const key = cacheable ? stable(request) : null;
    let value;
    try {
      value = await call('/api/serving/v1', { body: request, signal, useBearer: Boolean(integrationKey && token) });
    } catch (error) {
      if (
        !fallbackRelease ||
        !cacheable ||
        !(error instanceof MeZolError) ||
        (error.status !== 0 && error.status < 500)
      )
        throw error;
      const stored = cache.get(stable([fallbackRelease, key]));
      if (!stored) throw error;
      return {
        ...structuredClone(stored.data),
        delivery: { mode: 'cached', saved_at: stored.at, reason: error.code },
      };
    }
    validateServingRelease(request, value);
    if (cacheable) {
      const cacheKey = stable([value.release_id, key]);
      cache.delete(cacheKey);
      const at = new Date(clock()).toISOString();
      if (value.source_context?.attribute_evidence !== 'online_required') {
        cache.set(cacheKey, { at, data: structuredClone(value) });
      }
      if (cache.size > cacheEntries) cache.delete(cache.keys().next().value);
    }
    return { ...value, delivery: { mode: 'server' } };
  }
  const pathFor = (domain, action) => {
    if (!Object.hasOwn(readActions, domain) || !/^[a-z]+(?:-[a-z]+)*$/.test(action))
      throw new TypeError('Invalid private resource');
    return '/api/' + domain + '/v1/' + action;
  };
  return {
    catalog,
    travel: (scope, options = {}) => call('/api/route/v1/estimate', { body: scope, signal: options.signal }),
    image: ({ product_id, gtin, category } = {}, options = {}) => {
      const q = new URLSearchParams();
      for (const [key, value] of Object.entries({ product_id, gtin, category }))
        if (value != null) q.set(key, value);
      return call('/api/catalog/v1/images?' + q, { signal: options.signal });
    },
    read: (domain, action, query = {}, options = {}) => {
      const path = pathFor(domain, action);
      if (!readActions[domain].has(action)) throw new TypeError('Unknown read operation');
      return call(path + '?' + new URLSearchParams(query), { privateData: true, signal: options.signal });
    },
    mutate: (domain, action, body, options = {}) => {
      const path = pathFor(domain, action);
      if (!writes[domain].includes(action) || !body || typeof body !== 'object' || Array.isArray(body))
        throw new TypeError('Expected a declared private command and a JSON object');
      return call(path, { privateData: true, body, signal: options.signal });
    },
    erasePrivateData: async ({ confirm, scope } = {}) => {
      if (
        confirm !== 'erase-private-shopping-data' ||
        typeof scope !== 'string' ||
        !/^[a-f0-9]{64}$/.test(scope)
      )
        throw new MeZolError(400, 'review_required');
      return call('/api/account/v1/private-data', {
        privateData: true,
        method: 'DELETE',
        body: { confirm, scope },
      });
    },
    contract: (options = {}) => call('/api/contract/v1/openapi.json', { signal: options.signal }),
    clearCache: () => cache.clear(),
  };
}
