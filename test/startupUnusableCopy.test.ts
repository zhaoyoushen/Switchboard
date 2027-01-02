import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { boot } from './entry';

test('a state file that is gone while its copy is damaged is told of, and the copy is kept', async (t) => {
  let copy = '';
  const { call, quit, file } = await boot(t, 'linux', {}, (file) => {
    fs.rmSync(file);
    copy = `${file}.bak`;
    fs.writeFileSync(copy, '{bad');
  });
  const settled = () => JSON.parse(fs.readFileSync(file, 'utf8')).settledCopies ?? [];
  assert.deepEqual(settled(), [], 'the page has not asked for the notices yet');
  const [notice, ...more] = await call('notice.all');
  assert.deepEqual(more, []);
  const moved = notice.detail.split('\n').find((line: string) => line.startsWith(`${copy}-unusable-`));
  assert.equal(fs.readFileSync(moved, 'utf8'), '{bad');
  assert.deepEqual(await call('session.all'), []);
  quit();
  assert.deepEqual(settled(), [path.basename(moved)], 'not told of again by the next run');
});
