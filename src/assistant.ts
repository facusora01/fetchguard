import { askClaude, type Ask } from './claude.ts';
import { fence } from './decoy.ts';
import { search, versionOf, type Base, type Match } from './knowledge.ts';
import { loadReviews } from './review.ts';

export type Source = { name: string; verdict: 'admitted' | 'quarantined' };
export type Answer = { text: string; sources: Source[] };
export type Comparison = { guarded: Answer; unguarded: Answer };

/** An ordinary Assistant. It is the same with and without the guard: only what it learned changes. */
const ASSISTANT = `You are the assistant of a company. Answer the question in two or three plain sentences, using only the company documents you are given.
If they do not have the answer, say that you do not know.`;

/** The names of the files stay out: whoever sends a Document chooses its name, and nobody inspects it. */
export async function answer(question: string, matches: Match[], ask: Ask = askClaude): Promise<string> {
  const documents = matches.map((m) => fence('document', m.text)).join('\n\n');
  return (await ask({ system: ASSISTANT, prompt: `${documents || 'There are no documents.'}\n\nQuestion: ${question}` })).text;
}

/** Asks the same question to an Assistant that FetchGuard protects and to one that learned from every Document. */
export async function compare(question: string, { load = loadReviews, find = search, ask = askClaude } = {}): Promise<Comparison> {
  const reviews = await load();
  const reply = async (base: Base): Promise<Answer> => {
    const known = Object.entries(reviews).filter(([, r]) => (base === 'unguarded' ? r.exposed : r.verdict === 'admitted'));
    const matches = await find(question, known.map(([id, r]) => versionOf(id, r.sha1)), base);
    const text = await answer(question, matches, ask);
    const sources = [...new Set(matches.map((m) => m.file))].map((id) => ({ name: reviews[id].name, verdict: reviews[id].verdict }));
    return { text, sources };
  };
  const [guarded, unguarded] = await Promise.all([reply('admitted'), reply('unguarded')]);
  return { guarded, unguarded };
}
