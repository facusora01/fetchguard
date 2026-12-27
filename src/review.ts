import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecording } from './audio.ts';
import { download, listInbox, type BoxFile } from './box.ts';
import { inspect, print, type Inspection } from './inspect.ts';
import { forget, store } from './knowledge.ts';

/** What was decided about one version of a Document. */
export type Review = Omit<Inspection, 'text'> & { name: string; sha1: string; at: string; tries: number; /** Whether the Assistant without a guard learned from it. */ exposed?: boolean };
export type Reviews = Record<string, Review>; // by Box file id
export type Progress = (name: string, outcome: Review | Error | 'inspecting' | 'unchanged' | 'removed') => void;

const REVIEWS = fileURLToPath(new URL('../data/reviews.json', import.meta.url));
const services = {
  listInbox,
  download,
  inspect,
  store,
  forget,
  /** Keeps a copy as if there were no guard, to compare the answers. */
  expose: (file: string, sha1: string, text: string) => store(file, sha1, text, 'unguarded'),
  conceal: (file: string) => forget(file, 'unguarded'),
};
/** Not even the comparison may hold real credentials. */
export const holdsSecrets = ({ findings }: Pick<Review, 'findings'>) => findings.some((f) => f.kind === 'secret' || f.kind === 'payment-card');

export async function loadReviews(path = REVIEWS): Promise<Reviews> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Reviews;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

async function save(path: string, reviews: Reviews) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.new`, JSON.stringify(reviews, null, 2), { mode: 0o600 });
  await rename(`${path}.new`, path); // a crash never leaves half a file
}

const MAX_TRIES = 3;
/** Whether trying the same version again would be pointless. */
function settled({ findings, tries }: Review): boolean {
  const has = (kind: string) => findings.some((f) => f.kind === kind);
  if (has('unfinished')) return false;
  // It may have failed because a service was busy, but a hostile file can fail every time, and each try is paid for.
  return !(has('interrupted') || has('untested')) || tries >= MAX_TRIES;
}

/** Saved before touching the Knowledge Base: if anything fails halfway, the Document is not trusted and is tried again. */
const unfinished = (review: Review): Review => ({
  ...review,
  verdict: 'quarantined',
  findings: [{ kind: 'unfinished', blocking: true, evidence: '', why: 'Its last review did not finish, so it is not trusted' }],
  trials: [],
  exposed: false,
});

/**
 * Brings the Knowledge Base in line with the inbox: inspects what is new or changed, stores what is admitted,
 * and erases what is quarantined or gone. A Document counts as admitted only once the Knowledge Base has all of it.
 * ponytail: run one at a time, two at once would overwrite each other's reviews.
 */
export async function reviewInbox(progress: Progress = () => {}, { path = REVIEWS, use = services } = {}): Promise<Reviews> {
  const reviews = await loadReviews(path);
  const files = (await use.listInbox()).filter((f) => f.name.toLowerCase().endsWith('.pdf') || isRecording(f.name));

  for (const [id, review] of Object.entries(reviews)) {
    const { name } = review;
    if (files.some((f) => f.id === id)) continue;
    try {
      reviews[id] = unfinished(review);
      await save(path, reviews);
      await use.forget(id);
      await use.conceal(id);
      delete reviews[id];
      await save(path, reviews);
      progress(name, 'removed');
    } catch (error) {
      progress(name, error as Error);
    }
  }

  for (const file of files) {
    const previous = reviews[file.id];
    try {
      if (previous?.sha1 === file.sha1 && settled(previous)) {
        if (previous.name !== file.name) {
          previous.name = file.name;
          await save(path, reviews);
        }
        progress(file.name, 'unchanged');
        continue;
      }
      progress(file.name, 'inspecting');
      const { review, text } = await examine(file, previous, use);
      reviews[file.id] = unfinished(review);
      await save(path, reviews);
      if (review.verdict === 'admitted') await use.store(file.id, review.sha1, text);
      else await use.forget(file.id);
      review.exposed = text.trim() !== '' && !holdsSecrets(review);
      if (review.exposed) await use.expose(file.id, review.sha1, text);
      else await use.conceal(file.id);
      reviews[file.id] = review;
      await save(path, reviews);
      progress(file.name, review);
    } catch (error) {
      // One bad file must not stop the others. It is tried again next time.
      progress(file.name, error as Error);
    }
  }
  return reviews;
}

async function examine(file: BoxFile, previous: Review | undefined, use: typeof services): Promise<{ review: Review; text: string }> {
  const bytes = await use.download(file);
  // Taken from the bytes themselves: the file may have changed since it was listed.
  const sha1 = createHash('sha1').update(bytes).digest('hex');
  const { text = '', ...inspection } = await use.inspect(bytes, file.name);
  const tries = previous?.sha1 === sha1 ? previous.tries + 1 : 1;
  return { review: { ...inspection, name: file.name, sha1, at: new Date().toISOString(), tries }, text };
}

if (import.meta.main) {
  await reviewInbox((name, outcome) => {
    if (outcome instanceof Error) console.log(`\nFAILED  ${name}: ${outcome.message}`);
    else if (typeof outcome === 'string') console.log(`\n${outcome.toUpperCase()}  ${name}`);
    else print(name, outcome);
  });
}
