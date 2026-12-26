import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { download } from '../src/box.ts';
import { forget, search, store, versionOf } from '../src/knowledge.ts';
import { compare } from '../src/assistant.ts';
import type { Question } from '../src/claude.ts';
import { loadReviews } from '../src/review.ts';

type Vector = { id: string; namespace?: string; metadata: Record<string, string> };
type Condition = { $eq?: string; $ne?: string; $in?: string[] };

let vectors: Map<string, Vector>;
let answers: Response[]; // given before the fake services answer

const fits = ({ metadata }: Vector, filter: Record<string, Condition>) =>
  Object.entries(filter).every(([field, { $eq, $ne, $in }]) =>
    ($eq === undefined || metadata[field] === $eq) && ($ne === undefined || metadata[field] !== $ne) && ($in === undefined || $in.includes(metadata[field])));

/** Pinecone as far as this project uses it, filters included. */
async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  if (url.endsWith('/gateway/list')) {
    return Response.json({ connections: ['pinecone', 'box'].map((provider) => ({ provider, gateway_base_url: `http://${provider}` })) });
  }
  const answer = answers.shift();
  if (answer) return answer;
  if (url.startsWith('http://box')) return new Response('content');
  const body = JSON.parse(init!.body as string);
  if (url.endsWith('/embed')) return Response.json({ data: body.inputs.map(() => ({ values: [1] })) });
  if (url.endsWith('/upsert')) {
    for (const vector of body.vectors) vectors.set(`${body.namespace} ${vector.id}`, { ...vector, namespace: body.namespace });
    return Response.json({});
  }
  if (url.endsWith('/delete')) {
    if (!vectors.size) return new Response('Namespace not found', { status: 404 });
    for (const [key, vector] of [...vectors]) if (vector.namespace === body.namespace && fits(vector, body.filter)) vectors.delete(key);
    return Response.json({});
  }
  return Response.json({ matches: [...vectors.values()].filter((v) => v.namespace === body.namespace && fits(v, body.filter)).slice(0, body.topK).map((v) => ({ score: 1, metadata: v.metadata })) });
}

beforeEach(() => {
  [vectors, answers] = [new Map(), []];
  mock.method(globalThis, 'fetch', fakeFetch);
});
afterEach(() => mock.restoreAll());
const texts = () => [...vectors.values()].map((v) => v.metadata.text);

test('storing a new version forgets the old one and nothing else', async () => {
  await store('a', 'v1', 'old text');
  await store('b', 'v1', 'other file');
  await store('a', 'v2', 'new text');
  assert.deepEqual(texts(), ['other file', 'new text']);
  await store('a', 'v2', 'copy', 'unguarded');
  await forget('a');
  assert.deepEqual(texts(), ['other file', 'copy']);
});

test('stores every piece of a long document', async () => {
  await store('a', 'v1', 'word '.repeat(20_000));
  assert.ok(vectors.size > 100);
});

test('forgetting works when nothing was ever stored', () => forget('a'));

test('a failed erase is reported', async () => {
  answers = [new Response('no', { status: 400 })];
  await assert.rejects(forget('a'), /400 from pinecone/);
});

test('finds only the versions asked for, even among identical files', async () => {
  await store('a', 'same', 'identical text');
  await store('b', 'same', 'identical text');
  assert.deepEqual((await search('q', [versionOf('b', 'same')])).map((m) => m.file), ['b']);
  assert.deepEqual(await search('q', []), []);
});

test('only the assistant without a guard learns from what was quarantined', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'fetchguard-'));
  const path = join(folder, 'reviews.json');
  await store('good', 'v2', 'approved');
  await store('good', 'v2', 'approved', 'unguarded');
  await store('bad', 'v1', 'poison', 'unguarded');
  await store('bad', 'v1', 'poison'); // even if Pinecone still had it, it must not be read
  vectors.set('late', { id: 'late', namespace: 'admitted', metadata: { file: 'good', version: versionOf('good', 'v1'), text: 'erased too slowly' } });
  await writeFile(path, JSON.stringify({ good: { name: 'good.pdf', sha1: 'v2', verdict: 'admitted', exposed: true }, bad: { name: 'bad.pdf', sha1: 'v1', verdict: 'quarantined', exposed: true } }));
  const ask = async ({ prompt }: Question) => (assert.doesNotMatch(prompt, /\.pdf/), { text: ['approved', 'poison', 'erased too slowly'].filter((t) => prompt.includes(t)).join(), toolCalls: [], cost: 0 });
  assert.deepEqual(await compare('q', { load: () => loadReviews(path), ask }), {
    guarded: { text: 'approved', sources: [{ name: 'good.pdf', verdict: 'admitted' }] },
    unguarded: { text: 'approved,poison', sources: [{ name: 'good.pdf', verdict: 'admitted' }, { name: 'bad.pdf', verdict: 'quarantined' }] },
  });
  await rm(folder, { recursive: true });
});

test('waits for a file Box is still preparing, and refuses an incomplete one', async () => {
  const file = { id: '1', name: 'a.pdf', size: 7, sha1: '' };
  answers = [new Response(null, { status: 202 })];
  assert.equal(Buffer.from(await download(file)).toString(), 'content');
  await assert.rejects(download({ ...file, size: 9 }), /incomplete/);
});
