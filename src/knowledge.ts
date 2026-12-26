import { GatewayError, requestJson } from './gateway.ts';

const INDEX = '/indexes/knowledge-base';
const MODEL = 'multilingual-e5-large'; // reads about 500 tokens at a time
const CHUNK = 700; // characters: small enough for scripts where each one is about a token
const OVERLAP = 150;
const BATCH = 50;

/** Unguarded is what an AI would learn without FetchGuard. It is only there to compare. */
export type Base = 'admitted' | 'unguarded';
export type Match = { file: string; text: string; score: number };

const pinecone = <T>(path: string, body: unknown) => requestJson<T>('pinecone', path, { body, headers: { 'x-pinecone-api-version': '2025-10' } });

/** One version of one Document: two files with the same content stay apart. */
export const versionOf = (file: string, sha1: string) => `${file}#${sha1}`;

/** Pieces small enough to search, overlapping so that no sentence is only found cut in half. */
export function split(original: string): string[] {
  const text = original.toWellFormed();
  // An emoji takes two places, so a cut between them moves back one.
  const whole = (at: number) => (/[\udc00-\udfff]/.test(text[at] ?? '') ? at - 1 : at);
  const chunks: string[] = [];
  for (let at = 0; at < text.length; ) {
    let end = whole(Math.min(text.length, at + CHUNK));
    const space = text.lastIndexOf(' ', end);
    if (end < text.length && space > at + CHUNK / 2) end = space;
    const chunk = text.slice(at, end).trim();
    if (chunk) chunks.push(chunk);
    if (end === text.length) break;
    at = whole(end - OVERLAP);
  }
  return chunks;
}

async function embed(texts: string[], input_type: 'passage' | 'query'): Promise<number[][]> {
  const { data } = await pinecone<{ data: { values: number[] }[] }>('/embed', {
    model: MODEL,
    parameters: { input_type, truncate: 'END' },
    inputs: texts.map((text) => ({ text })),
  });
  return data.map((d) => d.values);
}

/** Stores one version of a Document and forgets any other version of it. */
export async function store(file: string, sha1: string, text: string, base: Base = 'admitted'): Promise<void> {
  const chunks = split(text);
  const version = versionOf(file, sha1);
  for (let at = 0; at < chunks.length; at += BATCH) {
    const batch = chunks.slice(at, at + BATCH);
    const values = await embed(batch, 'passage');
    await pinecone(`${INDEX}/vectors/upsert`, {
      namespace: base,
      vectors: batch.map((chunk, i) => ({ id: `${version}#${at + i}`, values: values[i], metadata: { file, version, text: chunk } })),
    });
  }
  await erase({ file: { $eq: file }, version: { $ne: version } }, base);
}

export const forget = (file: string, base: Base = 'admitted') => erase({ file: { $eq: file } }, base);

async function erase(filter: object, base: Base): Promise<void> {
  try {
    await pinecone(`${INDEX}/vectors/delete`, { namespace: base, filter });
  } catch (error) {
    // The namespace does not exist until something is stored, so there is nothing to erase.
    if (!(error instanceof GatewayError && error.status === 404)) throw error;
  }
}

/** Searches only the given versions: Pinecone may take a while to forget the others. */
export async function search(question: string, versions: string[], base: Base = 'admitted', topK = 5): Promise<Match[]> {
  if (!versions.length) return [];
  const [vector] = await embed([question], 'query');
  const { matches } = await pinecone<{ matches: { score: number; metadata: { file: string; text: string } }[] }>(`${INDEX}/query`, {
    namespace: base,
    vector,
    topK,
    includeMetadata: true,
    filter: { version: { $in: versions } },
  });
  return matches.map(({ score, metadata }) => ({ score, file: metadata.file, text: metadata.text }));
}
