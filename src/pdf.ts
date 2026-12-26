import { spawn } from 'node:child_process';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

export type HiddenReason = 'not visible on the page' | 'outside the page' | 'too small to read' | 'written without showing';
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

/** The document could not be fully read, so it must not be admitted. */
export class UninspectableError extends Error {}
/** The reader did not finish. A busy machine can cause it, and so can a hostile file. */
export class InterruptedError extends Error {}

const READER = fileURLToPath(new URL('../reader/target/release/reader', import.meta.url));

/** Reads a PDF with the program in `reader/`, a separate process with limited time, memory and permissions. */
export async function readPdf(bytes: Uint8Array, timeout = 120_000): Promise<PdfContent> {
  const child = spawn(READER, { stdio: ['pipe', 'pipe', 'ignore'], timeout, killSignal: 'SIGKILL', env: {} });
  child.stdin.on('error', () => {}); // the reader may die before taking everything
  child.stdin.end(bytes);
  const exit = new Promise<string | null>((resolve) => {
    child.on('error', (error) => resolve(error.message));
    child.on('close', (code) => resolve(code === 0 ? null : child.killed ? 'took too long to examine' : 'crashed the examiner'));
  });
  const [output, failure] = await Promise.all([text(child.stdout), exit]);
  if (failure) throw new InterruptedError(failure);
  const answer = JSON.parse(output) as { content: PdfContent } | { error: string };
  if ('error' in answer) throw new UninspectableError(answer.error);
  return answer.content;
}
