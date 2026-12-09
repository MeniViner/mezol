import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountRoutes } from '../lib/account-platform.mjs';
import { sourceListRoutes } from '../lib/source-lists.mjs';
import { purchaseRoutes } from '../lib/purchases.mjs';

const spec = JSON.parse(
  await readFile(new URL('../docs/backend-v0.7/openapi.json', import.meta.url), 'utf8')
);
const operations = Object.entries(spec.paths).flatMap(([path, verbs]) =>
  Object.keys(verbs).map((verb) => verb.toUpperCase() + ' ' + path)
);

test('every private v1 router operation is represented by an authenticated contract', () => {
  const routes = [
    ...Object.keys(accountRoutes()),
    ...Object.keys(sourceListRoutes()),
    ...Object.keys(purchaseRoutes()),
    'GET /api/account/v1/private-data',
    'DELETE /api/account/v1/private-data'
  ].sort();
  const documented = operations
    .filter(
      (op) => op.includes('/api/lists/') || op.includes('/api/purchases/') || op.includes('/api/account/')
    )
    .sort();
  assert.deepEqual(documented, routes);
  for (const op of routes) {
    const [method, path] = op.split(' ');
    const operation = spec.paths[path][method.toLowerCase()];
    assert.ok(
      operation.security.some((scheme) => 'firebaseIdToken' in scheme),
      op
    );
    assert.equal(
      operation.security.some((scheme) => 'sessionCookie' in scheme),
      op !== 'DELETE /api/account/v1/private-data',
      op
    );
    assert.ok(operation.responses['200'] && operation.responses.default, op);
  }
});

test('the bundled document resolves locally and every public dispatch has a declared result', () => {
  function inspect(value) {
    if (value === null || typeof value !== 'object') return;
    if (value.$ref) {
      assert.ok(value.$ref.startsWith('#/components/'), value.$ref);
      const target = value.$ref
        .slice(2)
        .split('/')
        .reduce((object, key) => object?.[key], spec);
      assert.ok(target, value.$ref);
    }
    for (const child of Object.values(value)) inspect(child);
  }
  inspect(spec);
  const lookup = spec.paths['/api/serving/v1'].post;
  const requestKinds = spec.components.schemas.ServingRequest.oneOf.map(
    ({ $ref }) => spec.components.schemas[$ref.split('/').at(-1)].properties.operation.const
  );
  assert.deepEqual(requestKinds.sort(), Object.keys(lookup['x-operation-response-schemas']).sort());
  assert.ok(!requestKinds.includes('basket_for_checkout') && !requestKinds.includes('basket_for_plan'));
});
