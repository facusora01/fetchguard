import { buffer } from 'node:stream/consumers';
import { detect, plainText, type Finding } from './detectors.ts';
import { readPdf } from './pdf.ts';

/** The text is missing when the PDF could not be read. */
export type Examination = { findings: Finding[]; text?: string };

/** Examines a PDF in this process. Hostile files can hang or crash it: use examinePdf instead. */
export async function examine(bytes: Uint8Array): Promise<Examination> {
  try {
    const content = await readPdf(bytes);
    return { findings: detect(content), text: plainText(content) };
  } catch (error) {
    return uninspectable((error as Error).message);
  }
}

export const uninspectable = (evidence: string, kind = 'uninspectable'): Examination => ({
  findings: [{ kind, blocking: true, evidence: evidence.slice(0, 200), why: 'It could not be examined, so it is not trusted' }],
});

if (import.meta.main) process.stdout.write(JSON.stringify(await examine(await buffer(process.stdin))));
