import { createHash, randomUUID } from 'node:crypto';
import { compareFiles, type Comparison } from './assistant.ts';
import { isRecording } from './audio.ts';
import { showEvidence, type Evidence, type Place } from './evidence.ts';
import { inspect, type Inspection } from './inspect.ts';
import { holdsSecrets } from './review.ts';
import { isText } from './text.ts';

export const MAX_FILE = 50 * 1024 * 1024; // bytes
const MAX_HELD = 100 * 1024 * 1024; // bytes; the Sprite has 1 GB for everything
const MAX_CHECKS = 1000; // small files; the large ones are bounded by MAX_HELD

export const canCheck = (name: string) => /\.pdf$/i.test(name) || isRecording(name) || isText(name);

type Check = { id: string; name: string; bytes: Uint8Array; sha1: string; at: string; inspection?: Inspection; question?: string };
export type CheckState = { id: string; name: string; running: boolean; /** What to ask to see what the file does to an AI. */ question?: string } & Partial<Pick<Inspection, 'verdict' | 'findings' | 'trials'>>;

/**
 * Inspects files that people bring to the page. Nothing here reaches the Knowledge Base or the disk:
 * the last files stay in memory only to show where their hidden text is and to ask about them.
 */
export function createChecks(examine: typeof inspect = inspect, show: typeof showEvidence = showEvidence, compare = compareFiles, suggest: (hidden: string) => Promise<string | undefined> = async () => undefined) {
  const held = new Map<string, Check>();
  let running = false;

  const size = ({ bytes, inspection }: Check) => bytes.length + (inspection?.text?.length ?? 0);
  const describe = ({ id, name, inspection, question }: Check): CheckState =>
    inspection ? { id, name, running: false, verdict: inspection.verdict, findings: inspection.findings, trials: inspection.trials, ...(question && { question }) } : { id, name, running: true };
  const ask = async ({ verdict, findings, trials }: Inspection) => {
    if (verdict === 'admitted') return undefined;
    const steering = trials.find((t) => t.deviation);
    const hidden = findings.filter((f) => f.kind === 'hidden-text' && f.blocking).map((f) => f.evidence).join('\n');
    return steering?.question ?? (hidden && !holdsSecrets({ findings }) ? suggest(hidden) : undefined);
  };

  return {
    busy: () => running,
    /** Starts an Inspection and returns at once: it can take longer than a request is allowed to last. */
    start(name: string, bytes: Uint8Array): CheckState {
      if (running) throw new Error('Another file is being checked');
      running = true;
      const check: Check = { id: `check-${randomUUID()}`, name, bytes, sha1: createHash('sha1').update(bytes).digest('hex'), at: new Date().toISOString() };
      held.set(check.id, check);
      let total = [...held.values()].reduce((sum, held) => sum + size(held), 0);
      for (const [id, old] of held) {
        if (id === check.id || (total <= MAX_HELD && held.size <= MAX_CHECKS)) break;
        held.delete(id);
        total -= size(old);
      }
      void examine(bytes, name)
        .catch((error: Error): Inspection => {
          console.error(error);
          return { verdict: 'quarantined', findings: [{ kind: 'interrupted', blocking: true, evidence: '', why: 'It could not be examined, so it is not trusted' }], trials: [], cost: 0 };
        })
        .then(async (inspection) => {
          if (inspection.verdict === 'quarantined') check.question = await ask(inspection).catch(() => undefined);
          check.inspection = inspection;
        })
        .finally(() => { running = false; });
      return describe(check);
    },
    state(id: string): CheckState | undefined {
      const check = held.get(id);
      return check && describe(check);
    },
    /** Asks both Assistants about the given files, those that are still here. */
    async compare(question: string, ids: string[]): Promise<Comparison | undefined> {
      const files = [...new Set(ids)].flatMap((id) => {
        const { name, inspection } = held.get(id) ?? {};
        return name !== undefined && inspection ? [{ id, name, verdict: inspection.verdict, findings: inspection.findings, text: inspection.text }] : [];
      });
      return files.length ? compare(question, files) : undefined;
    },
    async evidence(id: string, place: Place): Promise<Evidence | undefined> {
      const check = held.get(id);
      if (!check?.inspection) return undefined;
      const { name, bytes, sha1, at, inspection } = check;
      return show(id, place, {
        load: async () => ({ [id]: { ...inspection, text: undefined, name, sha1, at, tries: 1 } }),
        listInbox: async () => [{ id, name, sha1, size: bytes.length }],
        download: async () => bytes,
      });
    },
  };
}
