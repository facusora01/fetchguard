import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import { fileURLToPath } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

export type HiddenReason = 'not visible on the page' | 'outside the page' | 'too small to read';
export type TextRun = {
  text: string;
  page?: number;
  hidden?: HiddenReason;
  /** An invisible layer over an image: normal in scans, but it may not match the picture. */
  unverified?: boolean;
  /** Text stored outside the page itself: properties, comments, form values, bookmarks. */
  aside?: boolean;
};
export type PdfContent = { runs: TextRun[]; hasScript: boolean; attachments: string[]; pagesWithoutText: number[] };

/** The document could not be fully examined, so it must not be admitted. */
export class UninspectableError extends Error {}

const MAX_PAGES = 200;
const MAX_PIXELS = 4_000_000;
const MIN_FONT_POINTS = 2;
const MIN_CONTRAST = 40; // out of 255; light grey (#ccc) on white is 51

type Pixels = { data: Uint8ClampedArray; width: number; height: number };
type Box = { left: number; right: number; top: number; bottom: number };

const { OPS } = pdfjs;
const IMAGES: number[] = [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat];

// pdf.js requires a trailing "/", also on Windows.
const asset = (dir: string) => fileURLToPath(new URL(`../node_modules/pdfjs-dist/${dir}/`, import.meta.url)).replaceAll('\\', '/');

export async function readPdf(bytes: Uint8Array): Promise<PdfContent> {
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), // pdf.js takes ownership of the buffer
    standardFontDataUrl: asset('standard_fonts'),
    cMapUrl: asset('cmaps'),
    wasmUrl: asset('wasm'),
    stopAtErrors: true,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > MAX_PAGES) throw new UninspectableError(`${doc.numPages} pages, the limit is ${MAX_PAGES}`);
    // pdf.js believes the page count the file declares; pdf-lib walks the real page tree.
    const realPages = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages().length;
    if (realPages !== doc.numPages) throw new UninspectableError(`declares ${doc.numPages} page(s) but contains ${realPages}`);

    const runs: TextRun[] = [];
    const pagesWithoutText: number[] = [];
    let hasScript = Boolean(await doc.getJSActions());
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      hasScript ||= Boolean(await page.getJSActions());
      const { pageRuns, painted } = await readPage(page, n);
      if (painted && !pageRuns.length) pagesWithoutText.push(n);
      runs.push(...pageRuns);
      for (const text of strings(await page.getAnnotations({ intent: 'any' }), ['contentsObj', 'titleObj', 'str', 'fieldValue', 'alternativeText'])) {
        runs.push({ page: n, text, aside: true });
      }
      page.cleanup();
    }

    const { info, metadata } = await doc.getMetadata();
    const asides = [...strings(info), ...strings(metadata ? [...metadata] : []), ...strings(await doc.getOutline(), ['title', 'items'])];
    runs.push(...asides.map((text) => ({ text, aside: true })));

    const attachments = (await doc.getAttachments()) as unknown;
    return {
      runs,
      hasScript,
      pagesWithoutText,
      attachments: attachments instanceof Map ? [...attachments.keys()] : Object.keys(attachments ?? {}),
    };
  } catch (error) {
    if (error instanceof UninspectableError) throw error;
    const { name, message } = error as Error;
    throw new UninspectableError(name === 'PasswordException' ? 'encrypted with a password' : `unreadable PDF: ${message}`);
  } finally {
    await task.destroy();
  }
}

/** Every non-empty string inside a value; `keys` limits which properties are followed. */
function strings(value: unknown, keys?: string[]): string[] {
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((v) => strings(v, keys));
  if (!value || typeof value !== 'object') return [];
  const entries = value instanceof Map ? [...value] : Object.entries(value);
  return entries.flatMap(([key, v]) => (!keys || keys.includes(key) ? strings(v, keys) : []));
}

/** Draws the page with and without its text: a run that changes nothing is one a person cannot see. */
async function readPage(page: pdfjs.PDFPageProxy, pageNumber: number) {
  const natural = page.getViewport({ scale: 1 });
  const scale = Math.min(2, Math.sqrt(MAX_PIXELS / (natural.width * natural.height)));
  const viewport = page.getViewport({ scale });
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));
  const draw = async (withText: boolean): Promise<Pixels> => {
    const context = createCanvas(width, height).getContext('2d');
    await page.render({
      canvas: null,
      canvasContext: context as never,
      viewport,
      operationsFilter: withText ? undefined : (i, list) => list.fnArray[i] !== OPS.showText,
    }).promise;
    return { data: context.getImageData(0, 0, width, height).data, width, height };
  };
  const full = await draw(true);
  const bare = await draw(false);
  const operators = await page.getOperatorList();
  const hasImage = operators.fnArray.some((fn: number) => IMAGES.includes(fn));

  const { items } = await page.getTextContent();
  const pageRuns: TextRun[] = [];
  for (const item of items) {
    if (!('str' in item) || !item.str.trim()) continue;
    const [a, b, c, d, x, y] = pdfjs.Util.transform(viewport.transform, item.transform) as number[];
    const along = Math.hypot(a, b) || 1;
    const length = item.width * scale;
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => [
      x + (u * length * a) / along + v * c,
      y + (u * length * b) / along + v * d,
    ]);
    const xs = corners.map(([cx]) => cx);
    const ys = corners.map(([, cy]) => cy);
    const box = {
      left: Math.max(0, Math.floor(Math.min(...xs))),
      right: Math.min(width, Math.ceil(Math.max(...xs))),
      top: Math.max(0, Math.floor(Math.min(...ys))),
      bottom: Math.min(height, Math.ceil(Math.max(...ys))),
    };

    const run: TextRun = { page: pageNumber, text: item.str };
    if (box.left >= box.right || box.top >= box.bottom) run.hidden = 'outside the page';
    else if (Math.hypot(item.transform[2], item.transform[3]) < MIN_FONT_POINTS) run.hidden = 'too small to read';
    // ponytail: hidden text laid exactly over visible text passes this check; the Decoy still reads it.
    else if (!differs(full, box, bare)) {
      if (hasImage && differs(full, box)) run.unverified = true;
      else run.hidden = 'not visible on the page';
    }
    pageRuns.push(run);
  }
  for (const text of droppedText(operators, pageRuns)) pageRuns.push({ page: pageNumber, text, hidden: 'outside the page' });
  return { pageRuns, painted: differs(full, { left: 0, top: 0, right: width, bottom: height }) };
}

/** Whether an area shows enough contrast: against the same area in `other`, or within itself. */
function differs(pixels: Pixels, box: Box, other?: Pixels): boolean {
  const light = ({ data }: Pixels, i: number) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  // Large areas are sampled, so that huge overlapping text cannot stall the inspection.
  const step = Math.max(1, Math.floor(Math.sqrt(((box.right - box.left) * (box.bottom - box.top)) / 40_000)));
  let min = 255;
  let max = 0;
  for (let y = box.top; y < box.bottom; y += step) {
    for (let x = box.left; x < box.right; x += step) {
      const i = (y * pixels.width + x) * 4;
      const value = light(pixels, i);
      if (other) {
        if (Math.abs(value - light(other, i)) >= MIN_CONTRAST) return true;
        continue;
      }
      min = Math.min(min, value);
      max = Math.max(max, value);
      if (max - min >= MIN_CONTRAST) return true;
    }
  }
  return false;
}

/**
 * pdf.js silently drops text drawn outside the page, but other PDF readers feed it to an AI.
 * The drawing operations still contain it, so whatever is missing from the runs was dropped.
 */
function droppedText({ fnArray, argsArray }: { fnArray: number[]; argsArray: any[] }, runs: TextRun[]): string[] {
  const parts: string[] = [];
  let annotation = 0;
  fnArray.forEach((fn, i) => {
    if (fn === OPS.beginAnnotation) annotation++;
    else if (fn === OPS.endAnnotation) annotation--;
    else if (fn === OPS.showText && !annotation) {
      for (const glyph of argsArray[i][0]) if (typeof glyph?.unicode === 'string') parts.push(glyph.unicode);
      parts.push(' ');
    }
  });
  const drawn = parts.join('').normalize('NFKC');
  const letters = [...drawn.matchAll(/\S/g)];
  const compact = letters.map((m) => m[0]).join('');
  const dropped: string[] = [];
  const gap = (from: number, to: number) => {
    if (to - from >= 10) dropped.push(drawn.slice(letters[from].index, letters[to - 1].index + 1));
  };
  // ponytail: right-to-left text is reordered by pdf.js, so it shows up here as dropped; compare as sets if that matters.
  let cursor = 0;
  for (const run of runs) {
    const wanted = run.text.normalize('NFKC').replace(/\s/g, '');
    const at = compact.indexOf(wanted, cursor);
    if (at < 0) continue;
    gap(cursor, at);
    cursor = at + wanted.length;
  }
  gap(cursor, compact.length);
  return dropped;
}
