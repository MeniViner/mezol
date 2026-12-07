import test from 'node:test';
import assert from 'node:assert/strict';
import { activeSallyItems } from '../hosting/sally-items.js';

test('Sally copy keeps edited quantities and omits purchased or empty rows', () => {
  assert.equal(activeSallyItems(' גמבה\r\n~לחם~\r\n\r\n4 תפוחים\n'), 'גמבה\n4 תפוחים');
  assert.equal(activeSallyItems('~סוכר~'), '');
});
