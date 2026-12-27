import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextLook } from '../web/guard.js';

test('the guard looks to one side and then to the other', () => {
  const first = nextLook({ side: 1, watching: false, seen: false }, () => 0.9);
  assert.ok(first.x < -0.6 && first.x >= -1);
  assert.ok(nextLook({ ...first, seen: false }, () => 0.9).x > 0.6);
});

test('it follows the pointer only when there is one, and never twice in a row', () => {
  assert.equal(nextLook({ side: 1, watching: false, seen: true }, () => 0).watching, true);
  assert.equal(nextLook({ side: 1, watching: false, seen: false }, () => 0).watching, false);
  assert.equal(nextLook({ side: 1, watching: true, seen: true }, () => 0).watching, false);
});
