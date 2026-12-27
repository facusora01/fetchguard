import { createHash } from 'node:crypto';
import { cutClip, type Clip } from './audio.ts';
import { download, listInbox } from './box.ts';
import type { Finding } from './detectors.ts';
import { drawPage, type Mark } from './pdf.ts';
import { loadReviews } from './review.ts';

const services = { load: loadReviews, listInbox, download, drawPage, cutClip };
export type Picture = { width: number; height: number; words: Mark[]; image: string };
export type Evidence = Picture | Clip;
/** Where hidden text was found: a page, or a second of a recording. */
export type Place = { page: number } | { second: number };

const drawn = new Map<string, Promise<Evidence | undefined>>();
const KEPT = 5; // a page full of noise takes 16 MB
let last: Promise<unknown> = Promise.resolve();

/** The picture of a page where hidden text was found, or the sound of a hidden voice. Undefined when the Document is gone or has changed since its Inspection. */
export async function showEvidence(id: string, place: Place, given: Partial<typeof services> = {}): Promise<Evidence | undefined> {
  const use = { ...services, ...given };
  const reviews = await use.load();
  const review = Object.hasOwn(reviews, id) ? reviews[id] : undefined;
  const finding = review?.findings.find((f) => f.kind === 'hidden-text' && ('page' in place ? f.page === place.page : f.second === place.second));
  if (!review || !finding) return undefined;
  const key = `${id}#${review.sha1}#${JSON.stringify(place)}`;
  const known = drawn.get(key);
  if (known) return known;

  // One at a time, and the same page only once: each takes as much memory as an Inspection.
  const evidence = last.then(() => show(id, finding, review.sha1, use));
  last = evidence.catch(() => {});
  if (drawn.size >= KEPT) drawn.delete(drawn.keys().next().value!);
  drawn.set(key, evidence);
  const discard = () => { if (drawn.get(key) === evidence) drawn.delete(key); };
  evidence.then((found) => found ?? discard(), discard);
  return evidence;
}

async function show(id: string, { page, second, until }: Finding, sha1: string, use: typeof services): Promise<Evidence | undefined> {
  const file = (await use.listInbox()).find((f) => f.id === id);
  if (!file) return undefined;
  const bytes = await use.download(file);
  if (createHash('sha1').update(bytes).digest('hex') !== sha1) return undefined;
  if (second !== undefined) return use.cutClip(bytes, second, until ?? second);
  const { png, ...picture } = await use.drawPage(bytes, page!);
  return { ...picture, image: `data:image/png;base64,${png.toString('base64')}` };
}
