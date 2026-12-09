import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeApi } from './api';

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
