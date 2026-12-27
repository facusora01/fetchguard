import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAILY = 5; // USD; what already started may go slightly over it
const FILE = fileURLToPath(new URL('../data/spent.json', import.meta.url));
const today = () => new Date().toISOString().slice(0, 10); // UTC

/** What the paid services cost today, kept on disk so that a restart does not forget it. */
export function spentToday(file = FILE): number {
  try {
    const { day, usd } = JSON.parse(readFileSync(file, 'utf8')) as { day: string; usd: number };
    return day === today() ? usd : 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error; // without knowing what was spent, nothing more is
  }
}

export function charge(usd: number, file = FILE) {
  const total = spentToday(file) + usd;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ day: today(), usd: total }), { mode: 0o600 });
}

export const overBudget = (file = FILE) => spentToday(file) >= DAILY;
