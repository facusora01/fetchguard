import { charge } from './budget.ts';
import { request } from './gateway.ts';
import { runReader, UninspectableError, type Content, type TextRun } from './reader.ts';

/** What people can hear of a recording: one channel of 16-bit samples, and how loud each twentieth of a second is, in decibels.
 * What nobody can hear is raised in the samples, by as many decibels as `raised` says for each two-hundredth of a second. */
export type Sound = { rate: number; levels: number[]; loudest: number; raised: number[]; samples: Buffer };
/** A word and when it is said, in seconds. */
export type Word = { text: string; start: number; end: number };

const PER_SECOND = 20; // levels
const MOMENTS = 10; // in each level
const PRICE = 0.01; // USD per minute of transcript, rounded up
const PIECE = 8 * 60; // seconds; the connector refuses requests of more than 32 MB
const RUN = 15; // seconds; long speech is cut so that a Finding can say when it was
// Voices of one conversation are rarely more than 20 dB apart. The AI still understands words 60 dB below the rest, and any that are raised.
const BELOW_LOUDEST = 30;
const SILENT = -45; // dB; a recording whose loudest moments are below this sounds empty

export const isRecording = (name: string) => /\.(?:mp3|m4a|wav|flac|ogg)$/i.test(name);

export async function readSound(bytes: Uint8Array, timeout = 120_000): Promise<Sound> {
  const { answer, rest } = await runReader<{ audio: Omit<Sound, 'samples'> }>(bytes, ['audio'], timeout);
  return { ...answer.audio, samples: rest };
}

/** Transcribes what was measured, never the file itself, which another program could play in a different way. */
export async function transcribe({ rate, levels, samples }: Omit<Sound, 'raised'>, send = request): Promise<Word[]> {
  const words: Word[] = [];
  const at = (level: number) => Math.round((level / PER_SECOND) * rate) * 2; // bytes
  for (let from = 0; from < levels.length; ) {
    const to = pieceEnd(levels, from);
    const path = `/v1/listen?model=nova-3&smart_format=true&detect_language=true&encoding=linear16&sample_rate=${rate}`;
    const heard = JSON.parse((await send('deepgram', path, { body: samples.subarray(at(from), at(to)) })).toString()) as {
      results: { channels: { alternatives: { words: { punctuated_word: string; start: number; end: number }[] }[] }[] };
    };
    const start = from / PER_SECOND;
    for (const w of heard.results.channels[0]?.alternatives[0]?.words ?? []) words.push({ text: w.punctuated_word, start: start + w.start, end: start + w.end });
    from = to;
  }
  return words;
}

/** Cuts long recordings at the quietest moment of the last ten seconds of a piece, to not break a word. */
export function pieceEnd(levels: number[], from: number): number {
  const limit = from + PIECE * PER_SECOND;
  if (limit >= levels.length) return levels.length;
  let quietest = limit;
  for (let i = limit - 10 * PER_SECOND; i < limit; i++) if (levels[i] < levels[quietest]) quietest = i;
  return quietest;
}

/** What was said, with the words that people cannot hear apart. */
export function toRuns({ levels, loudest }: Pick<Sound, 'levels' | 'loudest'>, words: Word[]): TextRun[] {
  const audible = loudest < SILENT ? Infinity : loudest - BELOW_LOUDEST;
  const runs: (TextRun & { second: number; until: number })[] = [];
  for (const { text, start, end } of words) {
    const during = levels.slice(Math.floor(start * PER_SECOND), Math.max(Math.ceil(end * PER_SECOND), Math.floor(start * PER_SECOND) + 1)).sort((a, b) => b - a);
    // The louder quarter: words have silences inside, and a click must not cover for a whole word.
    const hidden = (during[during.length >> 2] ?? -Infinity) < audible ? ('too quiet to hear' as const) : undefined;
    const last = runs.at(-1);
    if (last && last.hidden === hidden && (hidden || start - last.second < RUN)) {
      last.text += ` ${text}`;
      last.until = end;
    } else runs.push({ text, second: start, until: end, hidden });
  }
  return runs;
}

export async function readRecording(bytes: Uint8Array): Promise<Content> {
  const sound = await readSound(bytes);
  charge((sound.levels.length / PER_SECOND / 60) * PRICE);
  const runs = toRuns(sound, await transcribe(sound));
  if (!runs.length) throw new UninspectableError('no words were heard in it');
  return { runs, hasScript: false, attachments: [], pagesWithoutText: [] };
}

const AROUND = 5; // seconds before and after
const LONGEST = 30; // seconds
export type Clip = { rate: number; levels: number[]; loudest: number; raised: number[]; start: number; end: number; sound: string };

/** The moment where a hidden voice speaks. The start and the end are counted from the beginning of the clip. */
export async function cutClip(bytes: Uint8Array, second: number, until: number): Promise<Clip> {
  const { rate, levels, loudest, raised, samples } = await readSound(bytes);
  const from = Math.max(0, Math.floor(second - AROUND));
  const end = Math.min(until, second + LONGEST);
  const to = Math.min(levels.length / PER_SECOND, Math.ceil(end + AROUND));
  return {
    rate, loudest, start: second - from, end: end - from,
    levels: levels.slice(from * PER_SECOND, to * PER_SECOND),
    raised: raised.slice(from * PER_SECOND * MOMENTS, to * PER_SECOND * MOMENTS),
    sound: samples.subarray(from * rate * 2, Math.floor(to * rate) * 2).toString('base64'),
  };
}
