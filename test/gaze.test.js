import assert from 'node:assert/strict';
import { test } from 'node:test';
import { towards } from '../web/gaze.js';

test('eyes go towards the pointer and never leave their place', () => {
  assert.deepEqual(towards(0, 0, 100, 5), [0, 0]);
  assert.deepEqual(towards(50, 0, 100, 5), [2.5, 0]);
  assert.deepEqual(towards(0, -9000, 100, 5), [0, -5]);
});
