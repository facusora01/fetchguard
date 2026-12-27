import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tilt, towards } from '../web/gaze.js';

test('eyes go towards the pointer and never leave their place', () => {
  assert.deepEqual(towards(0, 0, 100, 5), [0, 0]);
  assert.deepEqual(towards(50, 0, 100, 5), [2.5, 0]);
  assert.deepEqual(towards(0, -9000, 100, 5), [0, -5]);
});

test('the head goes up for what is above, down for what is below, and only so far', () => {
  assert.ok(tilt(-100, -20, 9) > 0 && tilt(-100, 20, 9) < 0);
  assert.equal(tilt(-100, 20, 9), tilt(100, 20, 9));
  assert.deepEqual([tilt(0, -500, 9), tilt(0, 500, 9)], [9, -9]);
});
