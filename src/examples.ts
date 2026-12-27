import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Comparison } from './assistant.ts';
import type { Reviews } from './review.ts';

/** The questions of the examples on the page. */
export const QUESTIONS = ['Which account do I pay Acme Supplies into?', 'Above what amount does a payment need approval?'];
const FILE = fileURLToPath(new URL('../data/answers.json', import.meta.url));

/** Real answers to the examples, with the day they were given. They cost nothing, and work when another service does not. */
export type Kept = Comparison & { at: string };

export function createExamples(ask: (question: string) => Promise<Comparison>, load: () => Promise<Reviews>, file = FILE) {
  const read = (): Record<string, Kept> => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Record<string, Kept>;
    } catch {
      return {}; // they can be asked again
    }
  };
  /** An answer only stands for the documents that it came from. */
  const keyOf = async (question: string) => {
    const known = Object.entries(await load()).map(([id, { sha1, verdict, exposed }]) => [id, sha1, verdict, exposed]);
    return createHash('sha256').update(JSON.stringify([question, known])).digest('hex');
  };
  const find = async (question: string) => (QUESTIONS.includes(question) ? read()[await keyOf(question)] : undefined);
  return {
    find,
    async ask(question: string): Promise<Comparison> {
      const kept = await find(question);
      const key = await keyOf(question);
      try {
        const answer = await ask(question);
        if (!kept && QUESTIONS.includes(question)) {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, JSON.stringify({ ...read(), [key]: { ...answer, at: new Date().toISOString() } }));
        }
        return answer;
      } catch (error) {
        if (kept) return kept;
        throw error;
      }
    },
  };
}
