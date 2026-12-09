import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeApi } from './api';
import { validateRuntimeConfig } from './runtime';

function fixtureResponse() {
  return new Response(JSON.stringify({
    schema_version: 1,
    release_id: 'a'.repeat(64),
    source_context: { kind: 'synthetic_fixture', access: 'published_release' },
    stores: [],
  }), { status: 200 });
}

afterEach(() => vi.unstubAllGlobals());

describe('catalog data boundary', () => {
  it('rejects a synthetic catalog when configured as online', async () => {
    vi.stubGlobal('location', { origin: 'https://example.test' });
    vi.stubGlobal('fetch', async () => fixtureResponse());
    await expect(makeApi('online', async () => null).catalog({ operation: 'regions' })).rejects.toMatchObject({
      code: 'data_mode_mismatch',
    });
  });

  it('returns explicitly labeled synthetic responses in fixture mode', async () => {
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:4397' });
    vi.stubGlobal('fetch', async () => fixtureResponse());
    await expect(makeApi('fixture', async () => null).catalog({ operation: 'regions' })).resolves.toMatchObject({
      source_context: { kind: 'synthetic_fixture' },
    });
  });
});


describe('public guest API', () => {
  const apiOrigin = 'https://p01--mezol-retailer-api--2h52f6452ygr.code.run';

  it('admits only the configured shopper host and expected Firebase project', () => {
    vi.stubGlobal('location', {protocol:'https:',hostname:'me-zol.web.app',origin:'https://me-zol.web.app'});
    const intent = {dataMode:'online',publicApi:{origin:apiOrigin}};
    expect(validateRuntimeConfig(intent).publicApi?.origin).toBe(apiOrigin);
    expect(validateRuntimeConfig({...intent,publicApi:{origin:'https://other.example'}}).publicApi).toBeUndefined();
    expect(validateRuntimeConfig({...intent,firebase:{projectId:'other-project',apiKey:'test',appId:'test'}}).firebase).toBeUndefined();
    expect(validateRuntimeConfig({...intent,dataMode:'fixture'}).publicApi).toBeUndefined();
  });

  it('keeps the catalog credentialless and authenticates only private requests', async () => {
    vi.stubGlobal('location', { origin: 'https://me-zol.web.app' });
    const fetcher = vi.fn(async (_url: URL, options?: RequestInit) => {
      const headers = new Headers(options?.headers);
      return headers.has('authorization') ? new Response(JSON.stringify({ success:true,data:[] })) :
        new Response(JSON.stringify({schema_version:1,release_id:'a'.repeat(64),source_context:{kind:'retailer_snapshot'}}));
    });
    vi.stubGlobal('fetch', fetcher);
    const api = makeApi('online', async () => 'test-firebase-bearer', undefined, apiOrigin);
    await api.catalog({operation:'regions'});
    await api.read('lists','index');
    const [[catalogUrl, catalogRequest], [accountUrl, accountRequest]] = fetcher.mock.calls;
    expect(catalogUrl.origin).toBe(apiOrigin);
    expect(accountUrl.origin).toBe(apiOrigin);
    expect(catalogRequest?.credentials).toBe('omit');
    expect(new Headers(catalogRequest?.headers).has('authorization')).toBe(false);
    expect(new Headers(catalogRequest?.headers).has('x-mezol-integration-key')).toBe(false);
    expect(new Headers(accountRequest?.headers).get('authorization')).toBe('Bearer test-firebase-bearer');
  });

  it('keeps parallel private reads below the regional hosted admission limit', async () => {
    vi.stubGlobal('location', { origin: 'https://me-zol.web.app' });
    let pending = 0;
    let peak = 0;
    vi.stubGlobal('fetch', async () => {
      pending += 1;
      peak = Math.max(peak, pending);
      await new Promise(resolve => setTimeout(resolve, 10));
      pending -= 1;
      return new Response(JSON.stringify({ success:true, data:[] }));
    });
    const api = makeApi('online', async () => 'test-firebase-bearer', undefined, apiOrigin);
    await Promise.all([
      api.read('account','profile'),
      api.read('lists','list',{id:'first'}),
      api.read('lists','list',{id:'second'}),
      api.read('lists','draft',{id:'third'}),
    ]);
    expect(peak).toBe(2);
  });

  it('retries a busy regional private read once after the server delay', async () => {
    vi.stubGlobal('location', { origin: 'https://me-zol.web.app' });
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status:429, headers:{'retry-after':'3'} }))
      .mockResolvedValueOnce(new Response(JSON.stringify({success:true,data:[]})));
    vi.stubGlobal('fetch', fetcher);
    vi.useFakeTimers();
    try {
      const api = makeApi('online', async () => 'test-firebase-bearer', undefined, apiOrigin);
      const result = expect(api.read('lists','index')).resolves.toEqual([]);
      await vi.advanceTimersByTimeAsync(2_999);
      expect(fetcher).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
