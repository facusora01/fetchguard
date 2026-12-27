import { spawn } from 'node:child_process';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

export type HiddenReason = 'not visible on the page' | 'outside the page' | 'too small to read' | 'written without showing' | 'too quiet to hear';
export type TextRun = {
  text: string;
  page?: number;
  /** When it is said in a recording, in seconds. */
  second?: number;
  until?: number;
  hidden?: HiddenReason;
  /** An invisible layer over an image: normal in scans, but it may not match the picture. */
  unverified?: boolean;
  /** Text stored outside the page itself: properties, comments, form values, bookmarks. */
  aside?: boolean;
};
/** What a Document says. */
export type Content = { runs: TextRun[]; hasScript: boolean; attachments: string[]; pagesWithoutText: number[] };

/** The document could not be fully read, so it must not be admitted. */
export class UninspectableError extends Error {}
/** The reader did not finish. A busy machine can cause it, and so can a hostile file. */
export class InterruptedError extends Error {}

const READER = fileURLToPath(new URL('../reader/target/release/reader', import.meta.url));

/** Makes a line where tasks run one at a time, in the order they came, even after one fails. */
export function createLine() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const turn = last.then(task);
    last = turn.catch(() => {});
    return turn;
  };
}

const inLine = createLine();
/** One at a time, whoever asks: each may take most of the memory of the machine. */
export const runReader = <T>(bytes: Uint8Array, args: string[], timeout: number) => inLine(() => run<T>(bytes, args, timeout));

/** Runs the program in `reader/`, a separate process with limited time, memory and permissions. */
async function run<T>(bytes: Uint8Array, args: string[], timeout: number): Promise<{ answer: T; rest: Buffer }> {
  const child = spawn(READER, args, { stdio: ['pipe', 'pipe', 'ignore'], timeout, killSignal: 'SIGKILL', env: {} });
  child.stdin.on('error', () => {}); // the reader may die before taking everything
  child.stdin.end(bytes);
  const exit = new Promise<string | null>((resolve) => {
    child.on('error', (error) => resolve(error.message));
    child.on('close', (code) => resolve(code === 0 ? null : child.killed ? 'took too long to examine' : 'crashed the examiner'));
  });
  const [output, failure] = await Promise.all([buffer(child.stdout), exit]);
  if (failure) throw new InterruptedError(failure);
  const end = output.indexOf('\n');
  const answer = JSON.parse(output.toString('utf8', 0, end)) as T | { error: string };
  if (answer && typeof answer === 'object' && 'error' in answer) throw new UninspectableError(answer.error);
  return { answer: answer as T, rest: output.subarray(end + 1) };
}
