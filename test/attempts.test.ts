import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAttempts, sourceOf } from '../src/attempts.ts';

const MINUTE = 60_000;

test('after five wrong codes, each further try waits longer', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  const attempts = createAttempts();
  for (const left of [4, 3, 2, 1]) assert.deepEqual([attempts.fail('a'), attempts.wait('a')], [left, 0]);
  for (const minutes of [1, 5, 15, 60, 60]) {
    assert.equal(attempts.fail('a'), 0);
    assert.equal(attempts.wait('a'), minutes * 60);
    t.mock.timers.tick(minutes * MINUTE - 1);
    assert.equal(attempts.wait('a'), 1);
    t.mock.timers.tick(1);
    assert.equal(attempts.wait('a'), 0);
  }
  assert.equal(attempts.wait('b'), 0);
  t.mock.timers.tick(24 * 60 * MINUTE);
  assert.equal(attempts.fail('a'), 4); // forgotten after a day
});

test('the right code starts the count again', () => {
  const attempts = createAttempts();
  for (let i = 0; i < 4; i++) attempts.fail('a');
  attempts.succeed('a');
  assert.equal(attempts.fail('a'), 4);
});

test('an IPv6 network counts as one address', () => {
  assert.equal(sourceOf('2001:db8:1:2:3:4:5:6'), sourceOf('2001:db8:1:2::9'));
  assert.notEqual(sourceOf('2001:db8:1:2::9'), sourceOf('2001:db8:1:3::9'));
  assert.equal(sourceOf('2001:db8::1'), '2001:db8:0:0');
  for (const address of ['1.2.3.4', '::ffff:1.2.3.4']) assert.equal(sourceOf(address), address);
});
