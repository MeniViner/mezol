import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import canonical from '../../test/fixtures/mezol-v07-r7.json' with { type: 'json' };

export const spec = canonical;
type Fixture = {
  release_id: string;
  region: string;
  stores: Record<string, string>;
  products: Record<string, { product_id: string; gtin: string | null; name: string }>;
};

export async function fixtureFile(): Promise<Fixture> {
  const path = process.env.MEZOL_E2E_FIXTURE_FILE;
  if (!path) throw new Error('Set MEZOL_E2E_FIXTURE_FILE to the pinned fixture runner output (fixture.json).');
  return JSON.parse(await readFile(path, 'utf8')) as Fixture;
}

export async function seedCanonicalBasket(page: Page, fixture: Fixture, splitMilk = false) {
  await page.goto('/');
  await page.waitForFunction(() => !!localStorage.getItem('mezol-v07:fixture:guest'));
  const items = spec.lines.map(row => ({
    id: row.id, name: row.name, quantity: row.quantity, unit: row.unit,
    productId: fixture.products[row.id].product_id, kind: 'exact',
  }));
  if (splitMilk) {
    const milk = items.find(row => row.id === 'milk')!;
    milk.quantity = 1;
    items.push({ ...milk, id: 'second-milk', name: 'חלב נוסף' });
  }
  await page.evaluate(async items => {
    const clientPath = '/api/sdk/v1/client.mjs';
    const { guestLibrary, openOfflineShopping } = await import(clientPath);
    const device = await openOfflineShopping({ database: 'mezol-v07:fixture:guest-library' });
    const source = localStorage.getItem('mezol-v07:fixture:guest');
    const library = await guestLibrary(device, source);
    const before = await library.read();
    await library.save('draft', { id: 'canonical-r7', name: 'קנייה שבועית', items }, {
      localRevision: before.localRevision, operationId: crypto.randomUUID(), activate: true,
    });
    device.close();
  }, items);
}
