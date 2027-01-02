import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { boot } from './entry';

test('a state file that is gone while its copy cannot be read is told of, and the copy is kept', async (t) => {
  let copy = '';
  const { boxes, call, quit } = await boot(t, 'linux', {}, (file) => {
    fs.rmSync(file);
    copy = `${file}.bak`;
    fs.mkdirSync(copy); // reading it fails, for any user and on any system
  });
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].args.length, 1);
  const moved = boxes[0].args[0].detail.split('\n').find((line: string) => line.startsWith(`${copy}-waiting-`));
  assert.ok(fs.statSync(moved).isDirectory());
  assert.deepEqual(await call('session.all'), []);
  quit();
});
