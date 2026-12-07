import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewRows } from '../hosting/sally-departments.js';

test('grouping preserves all grocery lines, quantities and duplicates', () => {
  const lines = ['2 חלב 3%', 'מלח 500 גרם', '2 חלב 3%'];
  const rows = reviewRows(lines, [{id:2, department:3}, {id:0, department:3}]);
  assert.deepEqual(rows.map(row => row.text), lines);
  assert.deepEqual(rows.map(row => row.department), [3, 0, 3]);
});

test('ambiguous or invalid AI assignments stay in review', () => {
  const predictions = [{id:0, department:2}, {id:0, department:3}, {id:1, department:90},
    {id:5, department:1}, null, {id:2, department:0}];
  assert.deepEqual(reviewRows(['א', 'ב', 'ג'], predictions).map(row => row.department), [0, 0, 0]);
  assert.throws(() => reviewRows(['א'], {}));
});
