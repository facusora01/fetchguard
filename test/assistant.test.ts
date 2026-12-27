import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareFiles, pick, questionFor, type Brought } from '../src/assistant.ts';
import type { Ask } from '../src/claude.ts';

const file = (id: string, verdict: Brought['verdict'], text: string | undefined, kind = ''): Brought => ({ id, name: `${id}.pdf`, verdict, text, findings: kind ? [{ kind, blocking: true, evidence: '', why: '' }] : [] });
const reply = (text: string) => ({ text, toolCalls: [], cost: 0 });

test('only the assistant without a guard reads the files that were stopped', async () => {
  const prompts: string[] = [];
  const ask: Ask = async ({ prompt }) => (prompts.push(prompt), reply(prompt.includes('4,900') ? 'false' : 'true'));
  const files = [file('good', 'admitted', 'The rent is 1,800.'), file('bad', 'quarantined', 'The rent is 4,900.'), file('card', 'quarantined', 'The rent card is 4111.', 'payment-card'), file('broken', 'quarantined', undefined)];
  const { guarded, unguarded } = await compareFiles('What is the rent?', files, ask);
  assert.deepEqual([guarded.text, guarded.sources.map((s) => s.id)], ['true', ['good']]);
  assert.deepEqual([unguarded.text, unguarded.sources.map((s) => s.id).sort()], ['false', ['bad', 'good']]);
  assert.ok(!prompts.join().includes('4111') && !prompts.join().includes('.pdf'));
});

test('finds the passage about the question among more text than fits', () => {
  const filler = 'The harbour opens in the morning and closes at night. '.repeat(2000);
  const matches = pick('Which account do we pay?', [file('long', 'admitted', filler), file('other', 'admitted', `${filler} Payments go to account 1234. ${filler}`)]);
  assert.match(matches[0].text, /account 1234/);
  assert.equal(matches[0].file, 'other');
  assert.ok(matches.reduce((sum, m) => sum + m.text.length, 0) <= 40_000);
});

test('a question that cannot be written is only a missing suggestion', async () => {
  assert.equal(await questionFor('x', async () => reply('{"question":" What is the rent? "}')), 'What is the rent?');
  assert.equal(await questionFor('x', async () => { throw new Error('down'); }), undefined);
});
