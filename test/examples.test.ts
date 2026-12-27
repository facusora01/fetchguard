import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Comparison } from '../src/assistant.ts';
import { createExamples, QUESTIONS } from '../src/examples.ts';
import type { Reviews } from '../src/review.ts';

test('keeps the answers to the examples while their documents stay the same', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'fetchguard-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const reviews: Reviews = { 7: { name: 'a.pdf', sha1: 'one', at: '', tries: 1, verdict: 'admitted', findings: [], trials: [], cost: 0 } };
  let down = false;
  const ask = async (question: string): Promise<Comparison> => {
    if (down) throw new Error('down');
    return { guarded: { text: question, sources: [] }, unguarded: { text: '', sources: [] } };
  };
  const { ask: answer, find } = createExamples(ask, async () => reviews, join(folder, 'data', 'answers.json'));
  await answer('Something else?');
  assert.equal(await find('Something else?'), undefined);
  for (const question of QUESTIONS) await answer(question);
  down = true;
  for (const question of QUESTIONS) assert.equal((await answer(question)).guarded.text, question);
  assert.ok((await find(QUESTIONS[0]))?.at);
  await assert.rejects(answer('Something else?'), /down/);
  reviews[7].sha1 = 'two';
  assert.equal(await find(QUESTIONS[0]), undefined);
});

test('the page asks the questions that are kept', () => {
  const page = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  for (const question of QUESTIONS) assert.ok(page.includes(`data-question="${question}"`) && page.includes(`>${question}</button>`), question);
});
