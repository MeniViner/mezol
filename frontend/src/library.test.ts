import { describe, expect, it } from 'vitest';
import { itemToWire, readRemoteLibrary } from './library';
import type { Api } from './api';

describe('v0.7 list wire boundary', () => {
  it('keeps the confirmed selection and Hebrew shopping need in the declared list fields', () => {
    const wire = itemToWire({
      id: 'milk', name: 'חלב', category: 'מוצרי חלב', quantity: 2, unit: 'package',
      kind: 'exact', productId: 'e6c25430541a837ccb548d323e5f4721', barcode: '09900000100018',
      note: 'לשבת',
    });
    expect(wire).toEqual({
      id: 'milk', name: 'חלב', category: 'מוצרי חלב', quantity: 2, unit: 'package',
      productId: 'e6c25430541a837ccb548d323e5f4721', note: 'לשבת', intent: undefined,
    });
    expect(wire).not.toHaveProperty('barcode');
  });

  it('rejects a mixed-revision list response before local edits are possible', async () => {
    const client = {
      read: async (_domain: string, action: string) => action === 'index'
        ? { revision: 9, lists: [{ id: 'saved', revision: 9 }], drafts: [], activeDraftId: null }
        : { id: 'saved', revision: 10, items: [] },
    } as unknown as Api;
    await expect(readRemoteLibrary(client)).rejects.toMatchObject({ status: 409 });
  });
});
