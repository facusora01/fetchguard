import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { split } from '../src/knowledge.ts';
import { loadReviews, reviewInbox } from '../src/review.ts';

const sha1 = (content: string) => createHash('sha1').update(content).digest('hex');

let folder: string;
let inbox: Record<string, string>; // id: content. Content with "bad" is quarantined, with "busy" untested, with "slow" interrupted.
let base: Map<string, string>; // the Knowledge Base
let exposed: Map<string, string>; // the copy without a guard
let inspected: string[];
let broken: Set<string>;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'fetchguard-'));
  [inbox, base, exposed, inspected, broken] = [{}, new Map(), new Map(), [], new Set()];
});
afterEach(() => rm(folder, { recursive: true }));

const fails = (service: string) => { if (broken.has(service)) throw new Error(`${service} is down`); };
const use = {
  listInbox: async () => Object.entries(inbox).map(([id, content]) => ({ id, name: id, size: 1, sha1: sha1(content) })),
  download: async ({ id }: { id: string }) => (fails(`download ${id}`), Buffer.from(inbox[id])),
  inspect: async (bytes: Uint8Array) => {
    const text = Buffer.from(bytes).toString();
    inspected.push(text);
    const kind = /bad|busy|slow|secret/.exec(text)?.[0].replace('busy', 'untested').replace('slow', 'interrupted');
    const findings = kind ? [{ kind, blocking: true, evidence: '', why: '' }] : [];
    return { verdict: kind ? ('quarantined' as const) : ('admitted' as const), findings, trials: [], cost: 0, text };
  },
  store: async (id: string, version: string, text: string) => {
    fails('store');
    assert.equal(version, sha1(text));
    base.set(id, text);
  },
  forget: async (id: string) => { fails('forget'); base.delete(id); },
  expose: async (id: string, _: string, text: string) => { exposed.set(id, text); },
  conceal: async (id: string) => { exposed.delete(id); },
};
const run = async () => {
  const outcomes: Record<string, string> = {};
  await reviewInbox((name, o) => (outcomes[name] = o instanceof Error ? o.message : typeof o === 'string' ? o : o.verdict), { path: join(folder, 'data', 'reviews.json'), use });
  return outcomes;
};
const saved = () => loadReviews(join(folder, 'data', 'reviews.json'));

test('stores only what is admitted and ignores other file types', async () => {
  inbox = { 'a.pdf': 'good', 'b.PDF': 'bad', 'c.txt': 'good', 'd.mp3': 'bad' };
  assert.deepEqual(await run(), { 'a.pdf': 'admitted', 'b.PDF': 'quarantined', 'd.mp3': 'quarantined' });
  assert.deepEqual([...base], [['a.pdf', 'good']]);
  assert.doesNotMatch(JSON.stringify(await saved()), /"text"/);
});

test('the copy without a guard holds everything but secrets', async () => {
  inbox = { 'a.pdf': 'good', 'b.pdf': 'bad', 'c.pdf': 'secret' };
  await run();
  assert.deepEqual([...exposed], [['a.pdf', 'good'], ['b.pdf', 'bad']]);
  inbox = { 'b.pdf': 'secret now' };
  await run();
  assert.equal(exposed.size, 0);
});

test('does not inspect the same version twice', async () => {
  inbox = { 'a.pdf': 'good', 'b.pdf': 'bad' };
  await run();
  assert.deepEqual(await run(), { 'a.pdf': 'unchanged', 'b.pdf': 'unchanged' });
  assert.equal(inspected.length, 2);
});

test('an admitted document that turns bad leaves the knowledge base', async () => {
  inbox = { 'a.pdf': 'good' };
  await run();
  inbox['a.pdf'] = 'bad now';
  assert.deepEqual(await run(), { 'a.pdf': 'quarantined' });
  assert.equal(base.size, 0);
});

test('a document removed from the inbox is forgotten', async () => {
  inbox = { 'a.pdf': 'good' };
  await run();
  inbox = {};
  assert.deepEqual(await run(), { 'a.pdf': 'removed' });
  assert.equal(base.size, 0);
  assert.deepEqual(await saved(), {});
});

test('tries again what could not be tested, a few times', async () => {
  inbox = { 'a.pdf': 'busy' };
  assert.deepEqual(await run(), { 'a.pdf': 'quarantined' });
  assert.deepEqual(await run(), { 'a.pdf': 'quarantined' });
  assert.equal(inspected.length, 2);
  for (let i = 0; i < 3; i++) await run();
  assert.equal(inspected.length, 3); // each try is paid for, so not forever
});

test('one failure neither stops the rest nor counts as reviewed', async () => {
  inbox = { 'a.pdf': 'good', 'b.pdf': 'also good' };
  broken.add('download a.pdf');
  assert.deepEqual(await run(), { 'a.pdf': 'download a.pdf is down', 'b.pdf': 'admitted' });
  broken.clear();
  assert.deepEqual(await run(), { 'a.pdf': 'admitted', 'b.pdf': 'unchanged' });
});

test('a file that hangs the examiner is not tried forever', async () => {
  inbox = { 'a.pdf': 'slow' };
  for (let i = 0; i < 5; i++) await run();
  assert.equal(inspected.length, 3);
  inbox['a.pdf'] = 'good';
  assert.deepEqual(await run(), { 'a.pdf': 'admitted' });
});

for (const [name, change] of [
  ['turned bad', () => { inbox['a.pdf'] = 'bad now'; }],
  ['was removed', () => { inbox = {}; }],
] as const) {
  test(`a document that ${name} is not trusted even if erasing it fails`, async () => {
    inbox = { 'a.pdf': 'good' };
    await run();
    change();
    broken.add('forget');
    assert.deepEqual(await run(), { 'a.pdf': 'forget is down' });
    assert.equal((await saved())['a.pdf'].verdict, 'quarantined');
    broken.clear();
    await run();
    assert.equal(base.size, 0);
  });
}

test('what a failed storing left behind is erased when the file goes away', async () => {
  inbox = { 'a.pdf': 'good' };
  broken.add('store');
  await run();
  assert.equal((await saved())['a.pdf'].verdict, 'quarantined');
  base.set('a.pdf', 'half of it');
  inbox = {};
  broken.clear();
  await run();
  assert.equal(base.size, 0);
});

test('splits text into overlapping pieces without losing any', () => {
  const words = Array.from({ length: 2000 }, (_, i) => `word${i}`);
  const chunks = split(words.join(' '));
  assert.ok(chunks.length > 5 && chunks.every((c) => c.length <= 700));
  assert.deepEqual(words.filter((w) => !chunks.some((c) => c.split(' ').includes(w))), []);
  assert.deepEqual([split(''), split('  '), split('short')], [[], [], ['short']]);
  assert.ok(split('x'.repeat(5000)).join('').length >= 5000);
  assert.ok(split(`a${'😀'.repeat(2000)}`).every((c) => c.isWellFormed()));
});
