import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextLook } from '../web/guard.js';

test('the guard looks ahead between one side and the other', () => {
  const places = [];
  let look = { side: 1, ahead: true };
  for (let i = 0; i < 4; i++) places.push(Math.sign((look = nextLook({ ...look, seen: false }, () => 0.9)).x));
  assert.deepEqual(places.map((n) => n + 0), [-1, 0, 1, 0]);
});

test('it follows the pointer only when there is one, and looks ahead afterwards', () => {
  const watching = nextLook({ side: 1, ahead: true, seen: true }, () => 0);
  assert.equal(watching.watching, true);
  assert.equal(nextLook({ side: 1, ahead: true, seen: false }, () => 0).watching, false);
  const after = nextLook({ ...watching, seen: true }, () => 0);
  assert.deepEqual([after.watching, after.x], [false, 0]);
});
