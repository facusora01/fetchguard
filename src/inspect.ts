import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { download, listInbox } from './box.ts';
import type { Finding } from './detectors.ts';
import { uninspectable } from './worker.ts';

const WORKER = fileURLToPath(new URL('./worker.ts', import.meta.url));

/**
 * Examines a PDF in a separate process with limited time and memory.
 * Never throws: whatever hangs, crashes or cannot be read is blocked.
 */
export async function inspectPdf(bytes: Uint8Array, timeout = 60_000): Promise<Finding[]> {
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
  if (failure) return [uninspectable(failure)];
  try {
    return JSON.parse(output) as Finding[];
  } catch {
    return [uninspectable('the examiner gave no answer')];
  }
}

function print(name: string, findings: Finding[]) {
  console.log(`\n${findings.some((f) => f.blocking) ? 'BLOCKED' : findings.length ? 'SUSPICIOUS' : 'CLEAN'}  ${name}`);
  for (const f of findings) {
    console.log(`  ${f.blocking ? '!' : '-'} ${f.kind}${f.page ? ` (page ${f.page})` : ''}: ${JSON.stringify(f.evidence)}\n      ${f.why}`);
  }
}

if (import.meta.main) {
  const paths = process.argv.slice(2);
  for (const path of paths) print(basename(path), await inspectPdf(await readFile(path)));
  for (const file of paths.length ? [] : await listInbox()) {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      console.log(`\nSKIPPED  ${file.name} (only PDF for now)`);
      continue;
    }
    // One bad file must not stop the others from being inspected.
    print(file.name, await download(file).then((bytes) => inspectPdf(bytes), (error: Error) => [uninspectable(error.message)]));
  }
}
