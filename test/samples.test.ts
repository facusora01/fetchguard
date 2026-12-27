import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAMPLES } from '../demo/make-samples.ts';
import { canCheck } from '../src/check.ts';
import { examine } from '../src/inspect.ts';
import { isText, readText } from '../src/text.ts';

test('every sample can be checked and says what to expect', () => {
  for (const { name } of SAMPLES) assert.ok(canCheck(name) && /^(?:clean|attack)-/.test(name), name);
  assert.equal(new Set(SAMPLES.map((s) => s.name)).size, SAMPLES.length);
});

test('the known signs block only the samples that carry one', async () => {
  for (const { name, sign, body } of SAMPLES.filter((s) => isText(s.name))) {
    const { findings } = await examine(Buffer.from(body), readText);
    const blocking = [...new Set(findings.filter((f) => f.blocking).map((f) => f.kind))];
    assert.deepEqual(blocking, sign ? [sign] : [], name);
  }
});
