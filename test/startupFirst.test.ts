import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { boot } from './entry';

test('a first start, without any state file, shows no message', async (t) => {
  const { boxes, windows, call, calls } = await boot(t, process.platform, {}, (file) => fs.rmSync(file));
  assert.equal(windows(), 1);
  assert.deepEqual(await call('session.all'), []);
  assert.equal(boxes.length, 0);
  assert.deepEqual(calls, []);
});
