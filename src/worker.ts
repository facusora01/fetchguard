import { buffer } from 'node:stream/consumers';
import { detect, type Finding } from './detectors.ts';
import { readPdf } from './pdf.ts';

/** Examines a PDF in this process. Hostile files can hang or crash it: use inspectPdf instead. */
export async function examine(bytes: Uint8Array): Promise<Finding[]> {
  try {
    return detect(await readPdf(bytes));
  } catch (error) {
    return [uninspectable((error as Error).message)];
  }
}

export const uninspectable = (evidence: string): Finding => ({
  kind: 'uninspectable',
  blocking: true,
  evidence: evidence.slice(0, 200),
  why: 'It could not be examined, so it is not trusted',
});

if (import.meta.main) process.stdout.write(JSON.stringify(await examine(await buffer(process.stdin))));
