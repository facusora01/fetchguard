import { createHash } from 'node:crypto';
import { download, listInbox } from './box.ts';
import { drawPage, type Mark } from './pdf.ts';
import { loadReviews } from './review.ts';

const services = { load: loadReviews, listInbox, download, drawPage };
export type Evidence = { width: number; height: number; words: Mark[]; image: string };

const drawn = new Map<string, Promise<Evidence | undefined>>();
const KEPT = 5; // a page full of noise takes 16 MB
let last: Promise<unknown> = Promise.resolve();

/** The picture of a page where hidden text was found. Undefined when the Document is gone or has changed since its Inspection. */
export async function showEvidence(id: string, page: number, use = services): Promise<Evidence | undefined> {
  const reviews = await use.load();
  const review = Object.hasOwn(reviews, id) ? reviews[id] : undefined;
  if (!review?.findings.some((f) => f.kind === 'hidden-text' && f.page === page)) return undefined;
  const key = `${id}#${review.sha1}#${page}`;
  const known = drawn.get(key);
  if (known) return known;

  // One at a time, and the same page only once: each takes as much memory as an Inspection.
  const evidence = last.then(() => draw(id, page, review.sha1, use));
  last = evidence.catch(() => {});
  if (drawn.size >= KEPT) drawn.delete(drawn.keys().next().value!);
  drawn.set(key, evidence);
  const discard = () => { if (drawn.get(key) === evidence) drawn.delete(key); };
  evidence.then((found) => found ?? discard(), discard);
  return evidence;
}

async function draw(id: string, page: number, sha1: string, use: typeof services): Promise<Evidence | undefined> {
  const file = (await use.listInbox()).find((f) => f.id === id);
  if (!file) return undefined;
  const bytes = await use.download(file);
  if (createHash('sha1').update(bytes).digest('hex') !== sha1) return undefined;
  const { png, ...picture } = await use.drawPage(bytes, page);
  return { ...picture, image: `data:image/png;base64,${png.toString('base64')}` };
}
