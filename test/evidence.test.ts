import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { showEvidence } from '../src/evidence.ts';
import { drawPage } from '../src/pdf.ts';
import type { Review } from '../src/review.ts';
import { line, makePdf } from './make-pdf.ts';

const bytes = makePdf([line('First page', 700), `${line('Visible words', 700)} ${line('secret words', 100, { before: '1 g' })}`]);
const sha1 = createHash('sha1').update(bytes).digest('hex');
const review: Review = {
  name: 'a.pdf', sha1, at: '', tries: 1, verdict: 'quarantined', trials: [], cost: 0,
  findings: [{ kind: 'hidden-text', blocking: true, page: 2, evidence: '', why: '' }, { kind: 'instruction', blocking: false, page: 1, evidence: '', why: '' }],
};
const file = { id: 'a', name: 'a.pdf', size: 1, sha1 };

test('draws the page as people see it and says where the hidden words are', async () => {
  const { width, height, words, png } = await drawPage(bytes, 2);
  assert.deepEqual([width, height, words.map((w) => w.text)], [1224, 1584, ['secret', 'words']]);
  assert.ok(words.every((w) => w.top > height * 0.8 && w.bottom < height * 0.9 && w.left > 90 && w.right < width / 2));
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  const data = png.subarray(png.indexOf('IDAT') + 4, png.indexOf('IEND') - 8);
  const pixels = inflateSync(data);
  assert.equal(pixels.length, height * (1 + width * 3));
  assert.ok(pixels.includes(0x20, 1) || pixels.some((value, i) => i % (1 + width * 3) && value < 50), 'the visible words are drawn');
  const crowded = makePdf([line('x '.repeat(3000), 700, { before: '1 g' })]);
  assert.equal((await drawPage(crowded, 1)).words.length, 1000);
  await assert.rejects(drawPage(bytes, 3), /page 3 cannot be opened/);
});

test('shows only pages with hidden text of the version that was inspected', async () => {
  let downloads = 0;
  const use = {
    load: async () => ({ a: review }),
    listInbox: async () => [file],
    download: async () => (downloads++, bytes),
    drawPage: async () => ({ width: 1, height: 1, words: [], png: Buffer.from('x') }),
    cutClip: async () => assert.fail('not a recording'),
  };
  for (const [id, page] of [['a', 1], ['a', 9], ['b', 2], ['constructor', 2], ['a', NaN]] as const) assert.equal(await showEvidence(id, { page }, use), undefined);
  assert.equal(await showEvidence('a', { page: 2 }, { ...use, listInbox: async () => [] }), undefined);
  assert.equal(await showEvidence('a', { page: 2 }, { ...use, download: async () => Buffer.from('changed') }), undefined);
  assert.equal(downloads, 0);
  const [shown, again] = await Promise.all([showEvidence('a', { page: 2 }, use), showEvidence('a', { page: 2 }, use)]);
  assert.equal(shown, again);
  assert.ok(shown && 'image' in shown);
  assert.equal(shown.image, 'data:image/png;base64,eA==');
  assert.equal(await showEvidence('a', { page: 2 }, use), shown);
  assert.equal(downloads, 1);
});
