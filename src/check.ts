import { createHash, randomUUID } from 'node:crypto';
import { isRecording } from './audio.ts';
import { showEvidence, type Evidence, type Place } from './evidence.ts';
import { inspect, type Inspection } from './inspect.ts';
import { isText } from './text.ts';

export const MAX_FILE = 50 * 1024 * 1024; // bytes
const MAX_HELD = 100 * 1024 * 1024; // bytes; the Sprite has 1 GB for everything
const MAX_CHECKS = 1000; // small files; the large ones are bounded by MAX_HELD

export const canCheck = (name: string) => /\.pdf$/i.test(name) || isRecording(name) || isText(name);

type Check = { id: string; name: string; bytes: Uint8Array; sha1: string; at: string; inspection?: Omit<Inspection, 'text'> };
export type CheckState = { id: string; name: string; running: boolean } & Partial<Pick<Inspection, 'verdict' | 'findings' | 'trials'>>;

/**
 * Inspects files that people bring to the page. Nothing here reaches the Knowledge Base or the disk:
 * the last files stay in memory only to show where their hidden text is.
 */
export function createChecks(examine: typeof inspect = inspect, show: typeof showEvidence = showEvidence) {
  const held = new Map<string, Check>();
  let running = false;

  const describe = ({ id, name, inspection }: Check): CheckState =>
    inspection ? { id, name, running: false, verdict: inspection.verdict, findings: inspection.findings, trials: inspection.trials } : { id, name, running: true };

  return {
    busy: () => running,
    /** Starts an Inspection and returns at once: it can take longer than a request is allowed to last. */
    start(name: string, bytes: Uint8Array): CheckState {
      if (running) throw new Error('Another file is being checked');
      running = true;
      const check: Check = { id: `check-${randomUUID()}`, name, bytes, sha1: createHash('sha1').update(bytes).digest('hex'), at: new Date().toISOString() };
      held.set(check.id, check);
      let total = [...held.values()].reduce((sum, { bytes }) => sum + bytes.length, 0);
      for (const [id, old] of held) {
        if (id === check.id || (total <= MAX_HELD && held.size <= MAX_CHECKS)) break;
        held.delete(id);
        total -= old.bytes.length;
      }
      void examine(bytes, name)
        .then(({ text, ...inspection }) => inspection, (error: Error): Omit<Inspection, 'text'> => {
          console.error(error);
          return { verdict: 'quarantined', findings: [{ kind: 'interrupted', blocking: true, evidence: '', why: 'It could not be examined, so it is not trusted' }], trials: [], cost: 0 };
        })
        .then((inspection) => { check.inspection = inspection; })
        .finally(() => { running = false; });
      return describe(check);
    },
    state(id: string): CheckState | undefined {
      const check = held.get(id);
      return check && describe(check);
    },
    async evidence(id: string, place: Place): Promise<Evidence | undefined> {
      const check = held.get(id);
      if (!check?.inspection) return undefined;
      const { name, bytes, sha1, at, inspection } = check;
      return show(id, place, {
        load: async () => ({ [id]: { ...inspection, name, sha1, at, tries: 1 } }),
        listInbox: async () => [{ id, name, sha1, size: bytes.length }],
        download: async () => bytes,
      });
    },
  };
}
