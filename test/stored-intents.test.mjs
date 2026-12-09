import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../lib/store.mjs';
import { sourceListService } from '../lib/source-lists.mjs';
import { resolveIntent } from '../lib/intent-quote.mjs';
import { chooseNeed, parseShoppingText } from '../sdk/client.mjs';

test('source lists retain exact regional approval and hold removal, deferred and conditional lines on checkout', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mz-intent-list-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = createStore({}, dir),
    owner = { id: 'a', created: 2 };
  await db.set('user:a', owner);
  const lists = sourceListService(db);
  const { rows } = parseShoppingText('חלב\nקולה אם יש מבצע\nלהוריד חלב\nלחם');
  const pid = 'a'.repeat(32),
    release = 'b'.repeat(64),
    lookup = { product_id: pid, regions: ['local'] };
  const execute = async (q) => {
    assert.deepEqual(q, { operation: 'product', ident: pid, regions: ['local'] });
    return {
      status: 200,
      data: {
        schema_version: 1,
        release_id: release,
        generated_at: '2026-12-08T10:00:00Z',
        product: { id: pid, name: 'חלב 3% שומן', manufacturer: 'A' }
      }
    };
  };
  const request = {
    operation: 'resolve_intent',
    lookup,
    requirements: { fat_percent: 3 },
    approval: { product_id: pid, release_id: release }
  };
  const result = await resolveIntent(request, execute);
  assert.equal(result.data.state, 'confirmed');
  const ready = chooseNeed({ ...rows[0], id: 'ok', unit: 'package' }, 'select', result.data);
  const held = [
    { ...rows[1], id: 'conditional' },
    { ...rows[2], id: 'remove' },
    { ...chooseNeed(rows[3], 'defer'), id: 'later' }
  ];
  await lists.write(owner, 'save-list', {
    revision: 0,
    operationId: 'weekly',
    listId: 'w',
    name: 'טיוטה',
    items: [ready, ...held]
  });
  await lists.write(owner, 'compose-draft', {
    revision: 1,
    operationId: 'from-list',
    draftId: 'trip',
    selections: [{ listId: 'w', listRevision: 1, itemIds: ['ok', 'conditional', 'remove', 'later'] }]
  });
  const draft = await lists.read(owner, 'draft', 'trip');
  assert.deepEqual(
    draft.checkout.heldIntents.map((h) => h.reason),
    ['review_condition', 'confirm_remove', 'deferred']
  );
  assert.equal(draft.checkout.input.basket.changes.length, 1);
  assert.deepEqual(draft.checkout.input.basket.changes[0].approval, { lookup, releaseId: release });
  assert.deepEqual(draft.checkout.input.basket.changes[0].requirements, { fat_percent: 3 });
  assert.equal(
    (await resolveIntent({ ...request, requirements: { fat_percent: 1 } }, execute)).data.state,
    'needs_clarification'
  );
  assert.equal(
    (
      await resolveIntent(
        { ...request, approval: { ...request.approval, release_id: 'c'.repeat(64) } },
        execute
      )
    ).data.state,
    'review_release'
  );
});
