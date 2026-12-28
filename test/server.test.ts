import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { get } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import { brotliDecompressSync } from 'node:zlib';
import { createChecks } from '../src/check.ts';
import type { Progress, Reviews } from '../src/review.ts';
import { QUESTIONS } from '../src/examples.ts';
import { createApp } from '../src/server.ts';

const CODE = 'correct-horse';
const reviews: Reviews = { 7: { name: 'a.pdf', sha1: 'secret-sha', at: 'now', tries: 1, verdict: 'admitted', findings: [], trials: [], cost: 1, exposed: true } };

let app: ReturnType<typeof createApp>;
let base: string;
let started: number;
let broke: boolean;
let kept: boolean;
let asked: string[];
let pause: Promise<void> | undefined;
let inspecting: Promise<void> | undefined;
let work: (progress: Progress) => Promise<unknown>;

beforeEach(async () => {
  [started, asked, pause] = [0, [], undefined];
  work = async () => {};
  inspecting = undefined;
  broke = kept = false;
  const checks = createChecks(
    async (bytes, name) => (await inspecting, { verdict: 'quarantined', findings: [{ kind: 'hidden-text', blocking: true, page: 1, evidence: `${name} ${bytes.length}`, why: '' }], trials: [], cost: 1, text: 'all of it' }),
    async () => ({ width: 2, height: 2, words: [], image: 'data:' }),
  );
  const answers = async (question: string) => (asked.push(question), await pause, { guarded: { text: 'right', sources: [] }, unguarded: { text: 'wrong', sources: [] } });
  const examples = { ask: answers, find: async (question: string) => (kept && question === QUESTIONS[0] ? { guarded: { text: 'kept', sources: [] }, unguarded: { text: '', sources: [] }, at: 'before' } : undefined) };
  app = createApp({ code: CODE, checks, spent: () => broke, examples, evidence: async (id, place) => (id === '7' && (('page' in place && place.page === 2) || ('second' in place && place.second === 62.4)) ? { width: 1, height: 1, words: [], image: 'data:' } : undefined), load: async () => reviews, review: (progress) => (started++, work(progress)) });
  await once(app.listen(0, '127.0.0.1'), 'listening');
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
afterEach(() => {
  app.close();
  app.closeAllConnections(); // or it waits for the ones kept alive
});

const post = (path: string, body: string, cookie = '') => fetch(base + path, { method: 'POST', body, headers: { cookie } });
const login = async () => (await post('/api/login', JSON.stringify({ code: CODE }))).headers.get('set-cookie')!.split(';')[0];
const state = async (cookie: string) => (await fetch(`${base}/api/state`, { headers: { cookie } })).json() as Promise<Record<string, any>>;

test('the links of the README lead to parts of the page that exist', async () => {
  const [readme, page] = await Promise.all(['../README.md', '../web/index.html'].map((file) => readFile(new URL(file, import.meta.url), 'utf8')));
  const parts = [...readme.matchAll(/sprites\.app\/#([\w-]+)/g)].map(([, id]) => id);
  assert.ok(parts.length);
  for (const id of parts) assert.ok(page.includes(`id="${id}"`), id);
});

test('without the code there are only the examples', async () => {
  work = async (progress) => progress('b.pdf', new Error('Box is down'));
  assert.equal((await post('/api/review', '{}', await login())).status, 202);
  for (const cookie of ['', '__Host-session=', '__Host-session=guess', `__Host-session=${CODE}`]) {
    const seen = await state(cookie);
    assert.deepEqual([seen.member, seen.problems, seen.documents.length], [false, [], 1]);
    assert.equal((await fetch(`${base}/api/evidence?id=7&page=2`, { headers: { cookie } })).status, 200);
    for (const path of ['/api/review', '/api/check?name=a.txt']) assert.equal((await post(path, '{}', cookie)).status, 401, path);
    for (const path of ['/api/check', '/api/check?id=x']) assert.equal((await fetch(base + path, { headers: { cookie } })).status, 401, path);
    for (const body of [{ question: 'which?' }, { question: QUESTIONS[0], files: [] }]) assert.equal((await post('/api/ask', JSON.stringify(body), cookie)).status, 401);
  }
  assert.deepEqual([started, asked], [1, []]);
});

test('an example is asked once and then kept, also when the money of the day is spent', async () => {
  const example = JSON.stringify({ question: QUESTIONS[0] });
  const answer = async (cookie = '') => ((await (await post('/api/ask', example, cookie)).json()) as any).guarded?.text;
  const cookie = await login();
  assert.equal(await answer(), 'right');
  kept = true;
  assert.deepEqual([await answer(), await answer(cookie)], ['kept', 'right']); // with the code it is asked now
  broke = true;
  assert.deepEqual([await answer(), await answer(cookie)], ['kept', 'kept']);
  kept = false;
  assert.equal((await post('/api/ask', example)).status, 503);
});

test('refuses a wrong code and malformed requests', async () => {
  for (const [body, status] of [['{"code":"wrong"}', 401], ['{"code":["correct-horse"]}', 401], ['null', 401], ['{', 400], ['x'.repeat(5000), 413]] as const) {
    const response = await post('/api/login', body);
    assert.equal(response.status, status, body.slice(0, 30));
    assert.equal(response.headers.get('set-cookie'), null);
  }
});

test('five wrong codes make that address wait, and nobody else', async () => {
  const attempt = (code: string, address: string) => fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ code }), headers: { 'fly-client-ip': address } });
  // All at once, so that being fast does not give more tries.
  const statuses = (await Promise.all(Array.from({ length: 12 }, () => attempt('wrong', '1.1.1.1')))).map((r) => r.status);
  assert.deepEqual(statuses.sort(), [...Array(4).fill(401), ...Array(8).fill(429)]);
  const refused = await attempt(CODE, '1.1.1.1');
  assert.deepEqual([refused.status, refused.headers.get('retry-after'), refused.headers.get('set-cookie')], [429, '60', null]);
  assert.equal((await attempt(CODE, '2.2.2.2')).status, 200);
});

test('the cookie cannot be read by scripts or sent from other sites', async () => {
  const cookie = (await post('/api/login', JSON.stringify({ code: ` ${CODE} ` }))).headers.get('set-cookie')!;
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict']) assert.ok(cookie.includes(flag));
  assert.ok(!cookie.includes(CODE));
});

test('a session ends on the server too, and its end cannot be changed', async () => {
  const signed = (ends: string) => `__Host-session=${ends}.${createHmac('sha256', CODE).update(`session ${ends}`).digest('hex')}`;
  const member = async (cookie: string) => (await state(cookie)).member;
  const cookie = await login();
  assert.equal(await member(cookie), true);
  assert.equal(await member(signed(String(Date.now() + 1000))), true); // so the next ones fail for their date alone
  for (const ends of [String(Date.now() - 1), '', 'never']) assert.equal(await member(signed(ends)), false, ends);
  assert.equal(await member(cookie.replace(/=\d+/, `=${Date.now() + 9e12}`)), false);
});

test('the page is sent compressed, and only once', async () => {
  const ask = (headers: Record<string, string>) => new Promise<{ status?: number; headers: Record<string, unknown>; body: Buffer }>((done, fail) => {
    get(`${base}/app.js`, { headers }, async (response) => done({ status: response.statusCode, headers: response.headers, body: Buffer.concat(await response.toArray()) })).on('error', fail);
  });
  const plain = await ask({});
  const small = await ask({ 'accept-encoding': 'gzip, br' });
  assert.deepEqual([plain.headers['content-encoding'], small.headers['content-encoding']], [undefined, 'br']);
  assert.deepEqual(brotliDecompressSync(small.body), plain.body);
  const again = await ask({ 'if-none-match': String(plain.headers.etag) });
  assert.deepEqual([again.status, again.body.length], [304, 0]);
  assert.ok(again.headers['content-security-policy']);
  assert.equal((await fetch(`${base}/api/state`)).headers.get('cache-control'), 'no-store');
});

test('a link to the page can show its picture', async () => {
  const picture = new URL(/property="og:image" content="([^"]+)"/.exec(await (await fetch(base)).text())![1]).pathname;
  for (const method of ['GET', 'HEAD']) {
    const response = await fetch(base + picture, { method });
    assert.deepEqual([response.status, response.headers.get('content-type')], [200, 'image/jpeg']);
  }
  assert.equal((await fetch(`${base}/api/state`, { method: 'HEAD' })).status, 401);
});

test('the tab of the page has its icon', async () => {
  const icon = (await (await fetch(base)).text()).match(/<link rel="icon" href="([^"]+)"/)![1];
  const response = await fetch(base + icon);
  assert.deepEqual([response.status, response.headers.get('content-type')], [200, 'image/png']);
});

test('only its own files may run on the page', async () => {
  const policy = (await fetch(base)).headers.get('content-security-policy')!;
  assert.match(policy, /default-src 'none'; script-src 'self';/);
  assert.doesNotMatch(policy, /unsafe/);
});

test('another site cannot start a review', async () => {
  const cookie = await login();
  const response = await fetch(`${base}/api/review`, { method: 'POST', headers: { cookie, 'sec-fetch-site': 'same-site' } });
  assert.equal(response.status, 403);
  assert.equal(started, 0);
});

test('starts nothing that costs money once the limit of the day is reached', async () => {
  const cookie = await login();
  broke = true;
  for (const path of ['/api/review', '/api/ask', '/api/check?name=a.pdf']) assert.equal((await post(path, '{"question":"which?"}', cookie)).status, 503, path);
  assert.equal((await fetch(`${base}/api/check`, { headers: { cookie } })).status, 503); // before sending a file in vain
  assert.equal((await fetch(`${base}/api/evidence?id=7&page=2`, { headers: { cookie } })).status, 200);
  assert.equal((await state(cookie)).documents.length, 1);
  assert.deepEqual([started, asked], [0, []]);
});

test('survives a request cut halfway', async () => {
  const socket = connect((app.address() as AddressInfo).port, '127.0.0.1');
  await once(socket, 'connect');
  socket.write('POST /api/login HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{"code"');
  await new Promise((done) => setTimeout(done, 50));
  socket.destroy();
  await new Promise((done) => setTimeout(done, 50));
  assert.equal((await fetch(base)).status, 200);
});

test('answers a question, and refuses an empty or endless one', async () => {
  const cookie = await login();
  for (const question of ['', '  ', 7, 'x'.repeat(301)]) assert.equal((await post('/api/ask', JSON.stringify({ question }), cookie)).status, 400);
  const answer = await post('/api/ask', JSON.stringify({ question: ' which? ' }), cookie);
  assert.equal(((await answer.json()) as any).guarded.text, 'right');
  assert.deepEqual(asked, ['which?']);
});

test('answers only two questions at once', async () => {
  const cookie = await login();
  const { promise, resolve } = Promise.withResolvers<void>();
  pause = promise;
  const first = [1, 2].map(() => post('/api/ask', '{"question":"which?"}', cookie));
  while (asked.length < 2) await new Promise((done) => setImmediate(done));
  assert.equal((await post('/api/ask', '{"question":"which?"}', cookie)).status, 429);
  resolve();
  assert.deepEqual((await Promise.all(first)).map((r) => r.status), [200, 200]);
  assert.equal((await post('/api/ask', '{"question":"which?"}', cookie)).status, 200);
});

test('shows a page only when there is evidence on it', async () => {
  const cookie = await login();
  for (const [query, status] of [['id=7&page=2', 200], ['id=7&second=62.4', 200], ['id=7&page=3', 404], ['id=7&second=9', 404], ['id=7', 404], ['', 404]] as const) {
    assert.equal((await fetch(`${base}/api/evidence?${query}`, { headers: { cookie } })).status, status, query);
  }
});

test('serves nothing outside the page', async () => {
  const cookie = await login();
  for (const path of ['/data/access-code', '/..%2fdata/access-code', '/constructor', '/api/other']) assert.equal((await fetch(base + path, { headers: { cookie } })).status, 404, path);
});

test('shows the documents, what is being inspected and what failed', async () => {
  const cookie = await login();
  const { promise, resolve } = Promise.withResolvers<void>();
  work = async (progress) => {
    progress('b.pdf', new Error('Box is down'));
    progress('c.pdf', 'inspecting');
    await promise;
    progress('c.pdf', 'unchanged');
    throw new Error('stopped');
  };
  assert.equal((await post('/api/review', '{}', cookie)).status, 202);
  assert.equal((await post('/api/review', '{}', cookie)).status, 202);
  assert.equal(started, 1); // never two reviews at once
  const during = await state(cookie);
  assert.deepEqual([during.running, during.inspecting, during.problems], [true, 'c.pdf', [{ name: 'b.pdf', message: 'Box is down' }]]);
  assert.deepEqual(during.documents, [{ id: '7', name: 'a.pdf', verdict: 'admitted', findings: [], trials: [], at: 'now', exposed: true }]);
  resolve();
  await new Promise((done) => setImmediate(done));
  const after = await state(cookie);
  assert.deepEqual([after.running, after.inspecting, after.problems.length], [false, undefined, 2]);
});

test('checks a file that somebody sends, without reviewing the inbox', async () => {
  const cookie = await login();
  const { promise, resolve } = Promise.withResolvers<void>();
  inspecting = promise;
  const sent = await post('/api/check?name=caf%C3%A9.pdf', 'x'.repeat(5000), cookie);
  assert.equal(sent.status, 202);
  const { id, running } = (await sent.json()) as any;
  assert.ok(running);
  assert.equal((await post('/api/check?name=b.pdf', 'x', cookie)).status, 429);
  const free = async () => !((await (await fetch(`${base}/api/check`, { headers: { cookie } })).json()) as any).busy;
  assert.equal(await free(), false);
  resolve();
  await new Promise((done) => setImmediate(done));
  assert.equal(await free(), true);
  const text = await (await fetch(`${base}/api/check?id=${id}`, { headers: { cookie } })).text();
  assert.equal(JSON.parse(text).findings[0].evidence, 'café.pdf 5000');
  assert.doesNotMatch(text, /all of it/);
  assert.equal((await fetch(`${base}/api/evidence?id=${id}&page=1`, { headers: { cookie } })).status, 200);
  assert.equal(started, 0);
});

test('refuses files that it cannot check', async () => {
  const cookie = await login();
  for (const [path, body, status] of [['?name=a.docx', 'x', 415], ['', 'x', 415], ['?name=a.pdf', '', 400], ['?name=a.txt', 'x'.repeat(1_600_000), 413]] as const) assert.equal((await post(`/api/check${path}`, body, cookie)).status, status, path);
  assert.equal((await fetch(`${base}/api/check?id=nothing`, { headers: { cookie } })).status, 404);
  const other = await fetch(`${base}/api/check?name=a.pdf`, { method: 'POST', body: 'x', headers: { cookie, 'sec-fetch-site': 'cross-site' } });
  assert.equal(other.status, 403);
  assert.equal((await post('/api/check?name=a.pdf', 'x', cookie)).status, 202); // a refusal does not block the next one
});

test('refuses a file that is too large before reading it', async () => {
  const cookie = await login();
  const socket = connect((app.address() as AddressInfo).port, '127.0.0.1');
  await once(socket, 'connect');
  socket.write(`POST /api/check?name=a.pdf HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nContent-Length: 60000000\r\n\r\n`);
  const [answer] = await once(socket, 'data');
  assert.match(String(answer), /^HTTP\/1.1 413/);
  socket.destroy();
});

test('a question about files asks only about files that are here', async () => {
  const cookie = await login();
  for (const [files, status] of [['a', 400], [[1], 400], [['check-gone'], 404], [[], 404]] as const) {
    assert.equal((await post('/api/ask', JSON.stringify({ question: 'Who?', files }), cookie)).status, status);
  }
  assert.deepEqual(asked, []); // never falls back to the inbox
});
