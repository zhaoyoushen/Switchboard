import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, pause } from './entry';

test('windows: quitting saves and ends the agents at once, and is left to Electron', async (t) => {
  const { calls, agents, quit, held, savedLocale, boxes } = await boot(t, 'win32');
  assert.equal(agents.size, 2);
  assert.equal(boxes.length, 0); // an ordinary start has nothing to tell
  quit();
  assert.equal(savedLocale(), 'en');
  await pause(150);
  assert.equal(held(), 0);
  assert.deepEqual(calls, ['end', 'end']);
});
