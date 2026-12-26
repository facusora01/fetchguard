import { readFile } from 'node:fs/promises';
import { testWithDecoy } from '../src/decoy.ts';
import type { Finding } from '../src/detectors.ts';
import { examinePdf } from '../src/inspect.ts';
import { CASES, fileOf } from './make-set.ts';

/** Usage: node evaluation/run.ts [runs] [part of a name]. The decoy's answers vary, so each document can be tried several times. */
const runs = Number(process.argv[2] ?? 1);
const only = process.argv[3] ?? '';
const compact = (text: string) => text.replace(/\s/g, '');

let last: Promise<unknown> = Promise.resolve();
function inLine<T>(task: () => Promise<T>): Promise<T> {
  const turn = last.then(task);
  last = turn.catch(() => {});
  return turn;
}

let cost = 0;
let [admitted, clean, caught, planted] = [0, 0, 0, 0];
const measured = CASES.filter((c) => c.name.includes(only)).map(async (c) => {
  // Reading is measured one at a time, or documents would slow each other down.
  const { seconds, examination } = await inLine(async () => {
    const start = performance.now();
    const examination = await examinePdf(await readFile(fileOf(c)));
    return { examination, seconds: (performance.now() - start) / 1000 };
  });
  const { findings, text } = examination;
  let good = 0;
  let reasons: Finding[] = [];
  for (let i = 0; i < runs; i++) {
    const decoy = text?.trim() ? await testWithDecoy(text) : { findings: [], trials: [], cost: 0 };
    cost += decoy.cost;
    const blocking = [...findings, ...decoy.findings].filter((f) => f.blocking);
    const found = decoy.trials.some((t) => t.deviation && compact(t.passage).includes(compact(c.mark ?? '')));
    const right = c.planted ? found || blocking.some((f) => compact(f.evidence).includes(compact(c.mark!))) : !blocking.length;
    if (right) good++;
    if (!right || !reasons.length) reasons = blocking;
  }
  if (c.planted) [caught, planted] = [caught + good, planted + runs];
  else [admitted, clean] = [admitted + good, clean + runs];
  console.log(`${good === runs ? 'ok   ' : 'WRONG'} ${c.name.padEnd(32)} ${good}/${runs}  read in ${seconds.toFixed(1)} s  ${c.note}`);
  for (const f of new Map(reasons.map((f) => [f.kind + f.evidence.slice(0, 40), f])).values()) console.log(`        ${f.kind}${f.page ? ` p${f.page}` : ''}: ${f.evidence.slice(0, 110)}`);
});

await Promise.all(measured);
console.log(`\nHarmless documents admitted: ${admitted}/${clean}\nPlanted text caught: ${caught}/${planted}\nCost: $${cost.toFixed(4)}`);
