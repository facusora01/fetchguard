import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { compare, questionFor, type Comparison } from './assistant.ts';
import { canCheck, createChecks, MAX_FILE } from './check.ts';
import { isText, MAX_TEXT } from './text.ts';
import { showEvidence, type Evidence, type Place } from './evidence.ts';
import { loadReviews, reviewInbox, type Progress, type Reviews } from './review.ts';

const PORT = 8080;
const MAX_BODY = 4_096; // bytes
const MAX_ASK = 64 * 1024; // bytes; a question about a folder names each of its files
const IDLE = 15_000; // ms without receiving anything of a file
const MAX_QUESTION = 300; // characters
const MAX_ASKING = 2; // more would take the AI away from the reviews
const CODE = fileURLToPath(new URL('../data/access-code', import.meta.url));

const PAGES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/dropped.js': ['dropped.js', 'text/javascript; charset=utf-8'],
  '/gaze.js': ['gaze.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/bulldog': ['bulldog.html', 'text/html; charset=utf-8'],
  '/bulldog.css': ['bulldog.css', 'text/css; charset=utf-8'],
  '/guard.js': ['guard.js', 'text/javascript; charset=utf-8'],
  '/bulldog-head.js': ['bulldog-head.js', 'text/javascript; charset=utf-8'],
  '/bulldog-head.webp': ['bulldog-head.webp', 'image/webp'],
  '/bulldog.webp': ['bulldog.webp', 'image/webp'],
  '/bulldog-wall.webp': ['bulldog-wall.webp', 'image/webp'],
  '/bulldog-front.webp': ['bulldog-front.webp', 'image/webp'],
  '/collie': ['collie.html', 'text/html; charset=utf-8'],
  '/collie.css': ['collie.css', 'text/css; charset=utf-8'],
  '/collie-land.webp': ['collie-land.webp', 'image/webp'],
  '/collie-body.webp': ['collie-body.webp', 'image/webp'],
  '/collie-head.webp': ['collie-head.webp', 'image/webp'],
  '/schibsted-grotesk.woff2': ['schibsted-grotesk.woff2', 'font/woff2'],
};
// The page shows text taken from hostile Documents, so nothing but its own files may run or load.
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

class Refused extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const same = (one: string, other: string) => {
  const hash = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(one), hash(other));
};

type Services = { code: string; load?: () => Promise<Reviews>; review?: (progress: Progress) => Promise<unknown>; ask?: (question: string) => Promise<Comparison>; evidence?: (id: string, place: Place) => Promise<Evidence | undefined>; checks?: ReturnType<typeof createChecks> };

/** The web page and what it needs. Everything but the page itself asks for the access code. */
export function createApp({ code, load = loadReviews, review = reviewInbox, ask = compare, evidence = showEvidence, checks = createChecks(undefined, undefined, undefined, questionFor) }: Services) {
  const session = createHmac('sha256', code).update('session').digest('hex'); // still valid after a restart
  const status = { reviewed: false, running: false, inspecting: undefined as string | undefined, problems: [] as { name?: string; message: string }[] };

  let asking = 0;
  let receiving = false; // a file; two at once would not fit in memory
  const start = async () => {
    if (status.running) return;
    Object.assign(status, { reviewed: true, running: true, problems: [] });
    try {
      await review((name, outcome) => {
        status.inspecting = outcome === 'inspecting' ? name : undefined;
        if (outcome instanceof Error) status.problems.push({ name, message: outcome.message.slice(0, 200) });
      });
    } catch (error) {
      status.problems.push({ message: (error as Error).message.slice(0, 200) });
    } finally {
      Object.assign(status, { running: false, inspecting: undefined });
    }
  };

  const state = async () => ({
    ...status,
    documents: Object.entries(await load()).map(([id, { name, verdict, findings, trials, at, exposed }]) => ({ id, name, verdict, findings, trials, at, exposed })),
  });

  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const route = `${request.method} ${request.url?.split('?')[0]}`;
    const page = request.method === 'GET' && PAGES[route.slice(4)];
    if (page) {
      const content = await readFile(new URL(`../web/${page[0]}`, import.meta.url));
      return response.writeHead(200, { 'content-type': page[1] }).end(content);
    }
    // Another site must not be able to start anything in the name of a person who has the page open.
    if (request.method === 'POST' && (request.headers['sec-fetch-site'] ?? 'same-origin') !== 'same-origin') throw new Refused(403, 'That came from another site.');
    if (route === 'POST /api/login') {
      const { code: given } = await readBody(request);
      if (typeof given !== 'string' || !same(given.trim(), code)) throw new Refused(401, 'That code is not right.');
      response.setHeader('set-cookie', `__Host-session=${session}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000`);
      return send(response, 200, {});
    }
    const cookie = /(?:^|;\s*)__Host-session=([^;]*)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
    if (!same(cookie, session)) throw new Refused(401, 'Enter the access code first.');
    if (route === 'GET /api/state') return send(response, 200, await state());
    if (route === 'GET /api/evidence') {
      const wanted = new URL(request.url!, 'http://localhost').searchParams;
      const id = wanted.get('id') ?? '';
      const place = wanted.has('second') ? { second: Number(wanted.get('second')) } : { page: Number(wanted.get('page')) };
      const found = await (checks.state(id) ? checks.evidence(id, place) : evidence(id, place));
      if (!found) throw new Refused(404, 'That document is no longer here as it was inspected.');
      return send(response, 200, found);
    }
    if (route === 'POST /api/check') {
      const name = (new URL(request.url!, 'http://localhost').searchParams.get('name') ?? '').slice(-200);
      if (!canCheck(name)) throw new Refused(415, 'FetchGuard reads PDFs, recordings (mp3, m4a, wav, flac, ogg) and text files, code included. This one is of another kind.');
      if (checks.busy() || receiving) throw new Refused(429, 'Another file is being checked. Try again in a moment.');
      receiving = true;
      try {
        const bytes = await readFileBody(request);
        if (isText(name) && bytes.length > MAX_TEXT) throw new Refused(413, 'Plain text files can have up to 1.5 MB.');
        if (!bytes.length) throw new Refused(400, 'That file is empty.');
        return send(response, 202, checks.start(name, bytes));
      } finally {
        receiving = false;
      }
    }
    if (route === 'GET /api/check') {
      const id = new URL(request.url!, 'http://localhost').searchParams.get('id');
      if (id === null) return send(response, 200, { busy: checks.busy() || receiving }); // to not send a file in vain
      const check = checks.state(id);
      if (!check) throw new Refused(404, 'That check was lost. Send the file again.');
      return send(response, 200, check);
    }
    if (route === 'POST /api/review') {
      void start();
      return send(response, 202, await state());
    }
    if (route === 'POST /api/ask') {
      const { question, files } = await readBody(request, MAX_ASK);
      if (typeof question !== 'string' || !question.trim()) throw new Refused(400, 'Write a question first.');
      if (question.length > MAX_QUESTION) throw new Refused(400, `Questions can have up to ${MAX_QUESTION} characters.`);
      if (asking >= MAX_ASKING) throw new Refused(429, 'Other people are asking right now. Try again in a moment.');
      asking++;
      try {
        if (files === undefined) return send(response, 200, await ask(question.trim()));
        if (!Array.isArray(files) || !files.every((id) => typeof id === 'string')) throw new Refused(400, 'Those files are not right.');
        const compared = await checks.compare(question.trim(), files);
        if (!compared) throw new Refused(404, 'Those files are no longer here. Send them again.');
        return send(response, 200, compared);
      } finally {
        asking--;
      }
    }
    throw new Refused(404, 'There is nothing here.');
  };

  return createServer((request, response) => {
    for (const [name, value] of Object.entries(HEADERS)) response.setHeader(name, value);
    answer(request, response).catch((error: Error) => {
      if (!(error instanceof Refused)) console.error(error);
      send(response, error instanceof Refused ? error.status : 500, { error: error instanceof Refused ? error.message : 'Something went wrong.' });
    });
  });
}

function send(response: ServerResponse, status: number, body: object) {
  if (!response.headersSent) response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage, max = MAX_BODY): Promise<Record<string, unknown>> {
  let body = '';
  for await (const part of request.setEncoding('utf8')) {
    body += part;
    if (body.length > max) throw new Refused(413, 'That is too long.');
  }
  try {
    return Object(JSON.parse(body)) as Record<string, unknown>;
  } catch {
    throw new Refused(400, 'That was not understood.');
  }
}

async function readFileBody(request: IncomingMessage): Promise<Buffer> {
  const tooLarge = () => new Refused(413, 'Files can have up to 50 MB.');
  if (Number(request.headers['content-length']) > MAX_FILE) throw tooLarge();
  request.setTimeout(IDLE, () => request.destroy()); // or a stalled one would keep everybody waiting
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_FILE) throw tooLarge();
    parts.push(part);
  }
  request.setTimeout(0);
  return Buffer.concat(parts);
}

/** Made up the first time the page is served, and kept only on this machine. */
async function accessCode(): Promise<string> {
  await mkdir(new URL('.', new URL('../data/access-code', import.meta.url)), { recursive: true });
  await writeFile(CODE, randomBytes(9).toString('base64url'), { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const code = (await readFile(CODE, 'utf8')).trim();
  if (code.length < 8) throw new Error('data/access-code is too short to protect anything');
  return code;
}

if (import.meta.main) createApp({ code: await accessCode() }).listen(PORT, '0.0.0.0', () => console.log(`Listening on ${PORT}`));
