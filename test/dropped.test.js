import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filesIn } from '../web/dropped.js';

const file = (name) => ({ name, isFile: true, file: (resolve) => resolve({ name }) });
/** Lists its children two at a time, as a browser does with a hundred. */
const folder = (name, ...children) => ({
  name,
  isDirectory: true,
  createReader: () => {
    const left = [...children];
    return { readEntries: (resolve) => resolve(left.splice(0, 2)) };
  },
});
const drop = (...entries) => ({ files: entries.map(({ name }) => ({ name })), items: entries.map((entry) => ({ kind: 'file', webkitGetAsEntry: () => entry })) });
const names = async (...entries) => (await filesIn(drop(...entries), 5)).map((f) => f.name);

test('opens folders, whatever their depth, and lists them in full', async () => {
  assert.deepEqual(await names(folder('samples', file('c.md'), file('a.md'), folder('b', file('b.pdf')), file('.DS_Store')), file('z.txt')), ['a.md', 'b.pdf', 'c.md', 'z.txt']);
});

test('loose files are taken as they come', async () => {
  assert.deepEqual(await names(file('b.md'), file('a.md')), ['b.md', 'a.md']);
});

test('refuses folders that are empty or too full', async () => {
  await assert.rejects(names(folder('empty')), /no files/);
  await assert.rejects(names(folder('full', ...'abcdef'.split('').map(file))), /more than 5 files/);
});
