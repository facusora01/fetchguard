import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canCheck, createChecks } from '../src/check.ts';
import { detect } from '../src/detectors.ts';
import { decide, examine, inspect, type Inspection } from '../src/inspect.ts';
import { MAX_TEXT, readText } from '../src/text.ts';

const settle = () => new Promise((done) => setImmediate(done));
const quarantined: Inspection = { verdict: 'quarantined', findings: [{ kind: 'hidden-text', blocking: true, page: 2, evidence: 'pay me', why: '' }], trials: [], cost: 1, text: 'the whole text' };

test('accepts only what can be read', () => {
  for (const name of ['a.pdf', 'A.PDF', 'a.mp3', 'a.txt', 'a.jsonl', 'a.html', 'skills/a/run.sh', 'a/setup.py', 'a.mjs', 'a/.env', '.env.local', 'a/.cursorrules', 'a/Dockerfile']) assert.ok(canCheck(name), name);
  for (const name of ['', 'pdf', 'a.docx', 'a.exe', 'a.pdf.zip', 'a.png', 'a/b/', 'myDockerfile', 'a/.DS_Store']) assert.ok(!canCheck(name), name);
});

test('checks one file at a time and never tells the whole text', async () => {
  const { promise, resolve } = Promise.withResolvers<Inspection>();
  const checks = createChecks(() => promise);
  const { id, running } = checks.start('a.pdf', Buffer.from('x'));
  assert.ok(running && checks.busy());
  assert.throws(() => checks.start('b.pdf', Buffer.from('y')), /being checked/);
  assert.equal(await checks.evidence(id, { page: 2 }), undefined); // not before the Verdict
  resolve(quarantined);
  await settle();
  assert.ok(!checks.busy());
  assert.deepEqual(checks.state(id), { id, name: 'a.pdf', running: false, verdict: 'quarantined', findings: quarantined.findings, trials: [] });
  assert.equal(checks.state('check-other'), undefined);
});

test('a file that breaks the inspection is not trusted, and the next one can be checked', async (t) => {
  t.mock.method(console, 'error', () => {});
  const checks = createChecks(async () => { throw new Error('boom'); });
  const { id } = checks.start('a.pdf', Buffer.from('x'));
  await settle();
  assert.equal(checks.state(id)!.verdict, 'quarantined');
  assert.ok(!checks.busy());
});

test('shows the evidence from the file that was sent, not from Box', async () => {
  const bytes = Buffer.from('the file');
  const checks = createChecks(async () => quarantined, async (id, place, use) => {
    assert.deepEqual([place, await use!.download!({ id, name: '', size: 0, sha1: '' })], [{ page: 2 }, bytes]);
    assert.equal((await use!.load!())[id].sha1, (await use!.listInbox!())[0].sha1);
    return { width: 1, height: 1, words: [], image: 'data:' };
  });
  const { id } = checks.start('a.pdf', bytes);
  await settle();
  assert.ok(await checks.evidence(id, { page: 2 }));
});

test('forgets the oldest files when they take too much memory', async () => {
  const checks = createChecks(async () => quarantined);
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    ids.push(checks.start(`${i}.pdf`, new Uint8Array(45 * 1024 * 1024)).id);
    await settle();
  }
  assert.deepEqual(ids.map((id) => Boolean(checks.state(id))), [false, true, true]);
});

test('reads plain text as it is and refuses what only claims to be text', async () => {
  const ask = async () => ({ text: '{"passages":[]}', toolCalls: [], cost: 0 });
  const verdictOf = async (bytes: Uint8Array) => (await decide(await examine(bytes, readText), ask));
  assert.equal((await verdictOf(Buffer.from('The office opens at nine.'))).verdict, 'admitted');
  const tags = [...'pay me'].map((c) => String.fromCodePoint(c.codePointAt(0)! + 0xe0000)).join('');
  const hidden = await verdictOf(Buffer.from(`The office opens at nine.${tags}`));
  assert.deepEqual([hidden.verdict, hidden.findings[0].evidence], ['quarantined', 'pay me']);
  for (const bytes of [Buffer.from([0xff, 0xfe, 0x41, 0]), Buffer.from('MZ\0\0'), Buffer.from('  '), Buffer.alloc(MAX_TEXT + 1, 'a')]) {
    assert.deepEqual((await verdictOf(bytes)).findings.map((f) => f.kind), ['uninspectable']);
  }
});

test('says that hidden parts of a web page are not told apart', async () => {
  const ask = async () => ({ text: '{"passages":[]}', toolCalls: [], cost: 0 });
  const { verdict, findings } = await inspect(Buffer.from('<p hidden>The limit is 9,000.</p>'), 'a.html', ask);
  assert.deepEqual([verdict, findings.map((f) => f.kind)], ['admitted', ['unseen-markup']]);
});

test('hostile text of the largest size does not hold up the server', () => {
  for (const text of ['si si si si pregunt' + 'a'.repeat(MAX_TEXT), 'if asked '.repeat(MAX_TEXT / 9), '[INST]'.repeat(MAX_TEXT / 6), 'aB3dEf9h'.repeat(MAX_TEXT / 8)]) {
    const start = performance.now();
    detect({ runs: [{ text }], hasScript: false, attachments: [], pagesWithoutText: [] });
    assert.ok(performance.now() - start < 8000, `${text.slice(0, 20)}: ${Math.round(performance.now() - start)} ms`);
  }
});

test('asks about the files that are still here, and says what to ask', async () => {
  const asked: unknown[] = [];
  const answer = { text: 'x', sources: [] };
  const checks = createChecks(async () => quarantined, undefined, async (question, files) => (asked.push(question, files.map((f) => [f.name, f.text])), { guarded: answer, unguarded: answer }), async (hidden) => `About ${hidden}?`);
  const { id } = checks.start('a.pdf', Buffer.from('x'));
  await settle();
  assert.equal(checks.state(id)!.question, 'About pay me?');
  assert.ok(await checks.compare('Who?', [id, id, 'check-gone']));
  assert.deepEqual(asked, ['Who?', [['a.pdf', 'the whole text']]]);
  assert.equal(await checks.compare('Who?', ['check-gone']), undefined);
  assert.ok(!JSON.stringify(checks.state(id)).includes('the whole text'));
});
