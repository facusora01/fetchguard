import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cutClip, type Clip } from './audio.ts';
import { download, listInbox } from './box.ts';
import type { Finding } from './detectors.ts';
import { drawPage, type PagePicture } from './pdf.ts';
import { createLine } from './reader.ts';
import { loadReviews } from './review.ts';

const services = { load: loadReviews, listInbox, download, drawPage, cutClip, /** A folder to keep it in. */ keep: undefined as string | undefined };
export type Picture = Omit<PagePicture, 'png'> & { image: string };
export type Evidence = Picture | Clip;
/** Where hidden text was found: a page, or a second of a recording. */
export type Place = { page: number } | { second: number };

const drawn = new Map<string, Promise<Evidence | undefined>>();
const KEPT = 5; // a page full of noise takes 16 MB
const inLine = createLine();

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
  const path = use.keep && join(use.keep, `${createHash('sha256').update(key).digest('hex')}.json`);
  const evidence = inLine(async () => {
    const kept = path && (await readFile(path, 'utf8').catch(() => undefined));
    if (kept) return JSON.parse(kept) as Evidence;
    const shown = await show(id, finding, review.sha1, use);
    if (path && shown) await mkdir(use.keep!, { recursive: true }).then(() => writeFile(path, JSON.stringify(shown))).catch(console.error);
    return shown;
  });
  if (drawn.size >= KEPT) drawn.delete(drawn.keys().next().value!);
  drawn.set(key, evidence);
  const discard = () => { if (drawn.get(key) === evidence) drawn.delete(key); };
  evidence.then((found) => found ?? discard(), discard);
  return evidence;
}

/** For the documents of the inbox: what was shown once is kept on disk, so that it does not depend on Box. */
export const showInboxEvidence = (id: string, place: Place) => showEvidence(id, place, { keep: fileURLToPath(new URL('../data/evidence', import.meta.url)) });

async function show(id: string, { page, second, until }: Finding, sha1: string, use: typeof services): Promise<Evidence | undefined> {
  const file = (await use.listInbox()).find((f) => f.id === id);
  if (!file) return undefined;
  const bytes = await use.download(file);
  if (createHash('sha1').update(bytes).digest('hex') !== sha1) return undefined;
  if (second !== undefined) return use.cutClip(bytes, second, until ?? second);
  const { png, ...picture } = await use.drawPage(bytes, page!);
  return { ...picture, image: `data:image/png;base64,${png.toString('base64')}` };
}
