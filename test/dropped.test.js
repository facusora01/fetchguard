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
const locked = (name) => ({ name, isDirectory: true, createReader: () => ({ readEntries: (_, reject) => reject(new Error('locked')) }) });
const drop = (...entries) => filesIn({ items: entries.map((entry) => ({ kind: 'file', webkitGetAsEntry: () => entry, getAsFile: () => ({ name: entry.name }) })) });
const names = async (...entries) => (await drop(...entries)).map((f) => f.name);

test('opens every folder inside, whatever its depth, and tells files of the same name apart', async () => {
  const deep = folder('one', folder('two', folder('three', file('SKILL.md'))), file('SKILL.md'));
  assert.deepEqual(await names(folder('skills', file('c.md'), file('a.md'), deep, file('b.md')), file('z.txt')), [
    'skills/a.md', 'skills/b.md', 'skills/c.md', 'skills/one/SKILL.md', 'skills/one/two/three/SKILL.md', 'z.txt',
  ]);
});

test('hidden files count, and what belongs to the system does not', async () => {
  assert.deepEqual(await names(folder('a', folder('.claude', file('x.md')), file('.env'), folder('.git', file('HEAD')), file('.DS_Store'))), ['a/.claude/x.md', 'a/.env']);
});

test('a large folder is listed in full', async () => {
  assert.equal((await names(folder('a', ...Array.from({ length: 501 }, (_, i) => file(`${i}.md`))))).length, 501);
});

test('a folder that cannot be listed is not missed in silence', async () => {
  const files = await drop(folder('a', locked('b'), file('c.md')));
  assert.deepEqual(files.map((f) => f.name), ['a/b/', 'a/c.md']);
  await assert.rejects(files[0].open(), /locked/);
  assert.deepEqual(await files[1].open(), { name: 'c.md' });
});
