import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { boot } from './entry';

test('a state file that is gone while its copy is damaged is told of, and the copy is kept', async (t) => {
  let copy = '';
  const { call, quit } = await boot(t, 'linux', {}, (file) => {
    fs.rmSync(file);
    copy = `${file}.bak`;
    fs.writeFileSync(copy, '{bad');
  });
  const [notice, ...more] = await call('notice.all');
  assert.deepEqual(more, []);
  const moved = notice.detail.split('\n').find((line: string) => line.startsWith(`${copy}-unusable-`));
  assert.equal(fs.readFileSync(moved, 'utf8'), '{bad');
  assert.deepEqual(await call('session.all'), []);
  quit();
});
