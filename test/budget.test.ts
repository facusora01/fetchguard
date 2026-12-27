import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { charge, overBudget, spentToday } from '../src/budget.ts';

test('adds up what is spent in a day, and starts again the next one', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fetchguard-'));
  t.after(() => rmSync(folder, { recursive: true }));
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T23:00:00Z') });
  const file = join(folder, 'data', 'spent.json');
  assert.equal(overBudget(file), false);
  charge(3, file);
  assert.equal(overBudget(file), false);
  charge(2, file);
  assert.deepEqual([spentToday(file), overBudget(file)], [5, true]);
  t.mock.timers.tick(2 * 60 * 60 * 1000);
  assert.deepEqual([spentToday(file), overBudget(file)], [0, false]);
  writeFileSync(file, '{');
  assert.throws(() => overBudget(file)); // a damaged count does not open the tap
});
