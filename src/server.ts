import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { createAttempts } from './attempts.ts';
import { compare, questionFor, type Comparison } from './assistant.ts';
import { MAX_FILE } from './box.ts';
import { overBudget } from './budget.ts';
import { canCheck, createChecks } from './check.ts';
import { isText, MAX_TEXT } from './text.ts';
import { showInboxEvidence, type Evidence, type Place } from './evidence.ts';
import { createExamples, QUESTIONS } from './examples.ts';
import { loadReviews, reviewInbox, type Progress, type Reviews } from './review.ts';

const PORT = 8080;
const MAX_BODY = 4_096; // bytes
const MAX_ASK = 64 * 1024; // bytes; a question about a folder names each of its files
const IDLE = 15_000; // ms without receiving anything of a file
const MAX_QUESTION = 300; // characters
const MAX_ASKING = 2; // more would take the AI away from the reviews
const SESSION = 30 * 24 * 60 * 60; // seconds
const CODE = fileURLToPath(new URL('../data/access-code', import.meta.url));

const PAGES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/lamp.js': ['lamp.js', 'text/javascript; charset=utf-8'],
  '/dropped.js': ['dropped.js', 'text/javascript; charset=utf-8'],
  '/gaze.js': ['gaze.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/collie-land.webp': ['collie-land.webp', 'image/webp'],
  '/collie-body.webp': ['collie-body.webp', 'image/webp'],
  '/collie-head.webp': ['collie-head.webp', 'image/webp'],
  '/icon.png': ['icon.png', 'image/png'],
  '/link.jpg': ['link.jpg', 'image/jpeg'], // what messengers show next to a link
  '/schibsted-grotesk.woff2': ['schibsted-grotesk.woff2', 'font/woff2'],
};
/** The files of the page, read and compressed once. Pictures and fonts are already compressed, and rarely change. */
const files = new Map(await Promise.all(Object.entries(PAGES).map(async ([path, [name, type]]) => {
  const content = await readFile(new URL(`../web/${name}`, import.meta.url));
  const written = type.startsWith('text/');
  const headers = {
    'content-type': type,
    'cache-control': written ? 'no-cache' : 'max-age=86400',
    etag: `W/"${createHash('sha256').update(content).digest('base64url')}"`,
    vary: 'accept-encoding',
  };
  return [path, { content, headers, small: written ? brotliCompressSync(content) : undefined }] as const;
})));
// The page shows text taken from hostile Documents, so nothing but its own files may run or load.
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(), payment=()',
  'cache-control': 'no-store',
};

class Refused extends Error {
  status: number;
  wait?: number;
  constructor(status: number, message: string, /** Seconds. */ wait?: number) {
    super(message);
    this.status = status;
    this.wait = wait;
  }
}

const same = (one: string, other: string) => {
  const hash = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(one), hash(other));
};

type Services = { code: string; load?: () => Promise<Reviews>; review?: (progress: Progress) => Promise<unknown>; ask?: (question: string) => Promise<Comparison>; evidence?: (id: string, place: Place) => Promise<Evidence | undefined>; checks?: ReturnType<typeof createChecks>; spent?: () => boolean; examples?: ReturnType<typeof createExamples> };

/** The web page and what it needs. Anybody can see the examples; whatever else costs money asks for the access code. */
export function createApp({ code, load = loadReviews, review = reviewInbox, ask = compare, evidence = showInboxEvidence, checks = createChecks(undefined, undefined, undefined, questionFor), spent = overBudget, examples = createExamples(ask, load) }: Services) {
  /** A session says when it ends, and is still valid after a restart. A new access code ends them all. */
  const session = (ends: string) => `${ends}.${createHmac('sha256', code).update(`session ${ends}`).digest('hex')}`;
  const status = { reviewed: false, running: false, inspecting: undefined as string | undefined, problems: [] as { name?: string; message: string }[] };

  const attempts = createAttempts();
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

  const state = async (member: boolean) => ({
    ...status,
    member,
    problems: member ? status.problems : [],
    documents: Object.entries(await load()).map(([id, { name, verdict, findings, trials, at, exposed }]) => ({ id, name, verdict, findings, trials, at, exposed })),
  });

  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const [path, search] = request.url!.split('?');
    const query = new URLSearchParams(search);
    const route = `${request.method} ${path}`;
    const file = ['GET', 'HEAD'].includes(request.method!) && files.get(path);
    if (file) {
      if (request.headers['if-none-match'] === file.headers.etag) return response.writeHead(304, file.headers).end();
      if (file.small && /\bbr\b/.test(String(request.headers['accept-encoding']))) return response.writeHead(200, { ...file.headers, 'content-encoding': 'br' }).end(file.small);
      return response.writeHead(200, file.headers).end(file.content);
    }
    // Another site must not be able to start anything in the name of a person who has the page open.
    if (request.method === 'POST' && (request.headers['sec-fetch-site'] ?? 'same-origin') !== 'same-origin') throw new Refused(403, 'That came from another site.');
    if (route === 'POST /api/login') {
      const { code: given } = await readBody(request);
      const address = String(request.headers['fly-client-ip'] ?? request.socket.remoteAddress); // Fly replaces whatever the sender wrote there
      const mayTry = () => {
        const wait = attempts.wait(address);
        if (wait) throw new Refused(429, 'Too many wrong codes. Try again later.', wait);
      };
      mayTry(); // even the right code waits, or guessing could go on
      if (typeof given !== 'string' || !same(given.trim(), code)) {
        console.warn(`${new Date().toISOString()} refused a wrong access code`);
        const left = attempts.fail(address);
        mayTry();
        throw new Refused(401, `That code is not right. ${left === 1 ? '1 try' : `${left} tries`} left.`);
      }
      attempts.succeed(address);
      response.setHeader('set-cookie', `__Host-session=${session(String(Date.now() + SESSION * 1000))}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${SESSION}`);
      return send(response, 200, {});
    }
    const cookie = /(?:^|;\s*)__Host-session=([^;]*)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
    const [ends] = cookie.split('.');
    const member = same(cookie, session(ends)) && Number(ends) > Date.now();
    const afford = () => {
      if (spent()) throw new Refused(503, 'This demo reached its spending limit for today. Try again tomorrow.');
    };
    if (route === 'GET /api/state') return send(response, 200, await state(member));
    if (route === 'GET /api/evidence') {
      const id = query.get('id') ?? '';
      const place = query.has('second') ? { second: Number(query.get('second')) } : { page: Number(query.get('page')) };
      const found = await (checks.state(id) ? checks.evidence(id, place) : evidence(id, place));
      if (!found) throw new Refused(404, 'That document is no longer here as it was inspected.');
      return send(response, 200, found);
    }
    if (!member && route !== 'POST /api/ask') throw new Refused(401, 'Enter the access code first.');
    if (route === 'POST /api/check') {
      afford();
      const name = (query.get('name') ?? '').slice(-200);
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
      const id = query.get('id');
      if (id === null) {
        afford(); // to not send a file in vain
        return send(response, 200, { busy: checks.busy() || receiving });
      }
      const check = checks.state(id);
      if (!check) throw new Refused(404, 'That check was lost. Send the file again.');
      return send(response, 200, check);
    }
    if (route === 'POST /api/review') {
      afford();
      void start();
      return send(response, 202, await state(member));
    }
    if (route === 'POST /api/ask') {
      const { question, files } = await readBody(request, MAX_ASK);
      if (typeof question !== 'string' || !question.trim()) throw new Refused(400, 'Write a question first.');
      if (question.length > MAX_QUESTION) throw new Refused(400, `Questions can have up to ${MAX_QUESTION} characters.`);
      // The first visitor to ask an example pays for its answer, which is then kept for the others.
      if (!member && (files !== undefined || !QUESTIONS.includes(question.trim()))) throw new Refused(401, 'Enter the access code to ask your own questions.');
      const kept = files === undefined ? await examples.find(question.trim()) : undefined;
      if (kept && (!member || spent())) return send(response, 200, kept);
      afford();
      if (asking >= MAX_ASKING) throw new Refused(429, 'Other people are asking right now. Try again in a moment.');
      asking++;
      try {
        if (files === undefined) return send(response, 200, await examples.ask(question.trim()));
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
      if (!(error instanceof Refused)) return send(response, 500, { error: 'Something went wrong.' });
      if (error.wait && !response.headersSent) response.setHeader('retry-after', error.wait);
      send(response, error.status, { error: error.message, wait: error.wait });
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
  await mkdir(dirname(CODE), { recursive: true });
  await writeFile(CODE, randomBytes(9).toString('base64url'), { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const code = (await readFile(CODE, 'utf8')).trim();
  if (code.length < 12) throw new Error('data/access-code is too short to protect anything');
  return code;
}

if (import.meta.main) createApp({ code: await accessCode() }).listen(PORT, '0.0.0.0', () => console.log(`Listening on ${PORT}`));
