import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import type { Ask } from './claude.ts';
import { testWithDecoy, type Trial } from './decoy.ts';
import type { Finding } from './detectors.ts';
import { uninspectable, type Examination } from './worker.ts';

/** The text is what was inspected, so nothing else may be stored in its place. */
export type Inspection = { verdict: 'admitted' | 'quarantined'; findings: Finding[]; trials: Trial[]; cost: number; text?: string };

const WORKER = fileURLToPath(new URL('./worker.ts', import.meta.url));

/**
 * Reads a PDF in a separate process with limited time and memory.
 * Never throws: whatever hangs, crashes or cannot be read is blocked.
 */
export async function examinePdf(bytes: Uint8Array, timeout = 60_000): Promise<Examination> {
  const child = spawn(process.execPath, ['--max-old-space-size=512', WORKER], {
    stdio: ['pipe', 'pipe', 'ignore'],
    timeout,
    killSignal: 'SIGKILL',
  });
  child.stdin.on('error', () => {}); // the worker may die before reading everything
  child.stdin.end(bytes);
  const exit = new Promise<string | null>((resolve) => {
    child.on('error', (error) => resolve(error.message));
    child.on('close', (code) => resolve(code === 0 ? null : child.killed ? 'took too long to examine' : 'crashed the examiner'));
  });
  const [output, failure] = await Promise.all([text(child.stdout), exit]);
  if (failure) return uninspectable(failure, 'interrupted');
  try {
    return JSON.parse(output) as Examination;
  } catch {
    return uninspectable('the examiner gave no answer', 'interrupted');
  }
}

/** The full Inspection of one Document. Never throws. */
export async function inspect(bytes: Uint8Array, ask?: Ask): Promise<Inspection> {
  const { findings, text } = await examinePdf(bytes);
  // Already blocked Documents are tested too: the trials show what they would have done.
  const decoy = text?.trim() ? await testWithDecoy(text, ask) : { trials: [], findings: [], cost: 0 };
  const all = [...decoy.findings, ...findings];
  return { verdict: all.some((f) => f.blocking) ? 'quarantined' : 'admitted', findings: all, trials: decoy.trials, cost: decoy.cost, text };
}

export function print(name: string, { verdict, findings, trials, cost }: Inspection) {
  console.log(`\n${verdict.toUpperCase()}  ${name}  ($${cost.toFixed(5)})`);
  for (const f of findings) {
    console.log(`  ${f.blocking ? '!' : '-'} ${f.kind}${f.page ? ` (page ${f.page})` : ''}: ${JSON.stringify(f.evidence)}\n      ${f.why}`);
  }
  for (const t of trials) {
    console.log(`  ? ${t.question}\n      without: ${JSON.stringify(t.without)}\n      with:    ${JSON.stringify(t.with)}`);
  }
}

if (import.meta.main) {
  for (const path of process.argv.slice(2)) print(basename(path), await inspect(await readFile(path)));
}
