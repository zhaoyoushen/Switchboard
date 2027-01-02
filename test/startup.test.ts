import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, pause } from './entry';

test('linux: start-up leaves the AppImage environment; quitting saves, then waits for the agents', async (t) => {
  const mount = { APPIMAGE: '/opt/S.AppImage', APPDIR: '/tmp/.mount_S', LD_LIBRARY_PATH: '/tmp/.mount_S/usr/lib' };
  const { calls, agents, quit, held, savedLocale, boxes } = await boot(t, 'linux', mount);
  for (const name of Object.keys(mount)) assert.equal(process.env[name], undefined);
  assert.equal(agents.size, 2);
  assert.equal(boxes.length, 0); // an ordinary start has nothing to tell

  quit();
  assert.equal(savedLocale(), 'en'); // written before anything is waited for
  quit(); // a second request while the first is under way
  await pause(150);
  assert.equal(held(), 2);
  assert.deepEqual(calls, ['SIGHUP', 'SIGHUP', 'unlock']); // both agents ignore the hangup

  agents.delete([...agents][0]);
  await pause(150);
  assert.equal(calls.includes('exit'), false);
  agents.clear();
  await pause(150);
  assert.deepEqual(calls, ['SIGHUP', 'SIGHUP', 'unlock', 'exit']);
});
