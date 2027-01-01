import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pretend, withEnv } from './platform';

// Runs the real entry point, src/backend/index.ts, on a stand-in for Electron that never becomes ready.
// It can be loaded once per test process, so everything about it is in one test.

test('start-up leaves the AppImage environment; quitting waits for the agents except on windows', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swb-start-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  withEnv(t, { APPIMAGE: '/opt/S.AppImage', APPDIR: '/tmp/.mount_S', LD_LIBRARY_PATH: '/tmp/.mount_S/usr/lib', SWB_USER_DATA: undefined });
  pretend(t, 'linux');

  const calls: string[] = [];
  const app = Object.assign(new EventEmitter(), {
    setAppUserModelId: () => {},
    requestSingleInstanceLock: () => true,
    releaseSingleInstanceLock: () => calls.push('unlock'),
    getPath: () => dir,
    whenReady: () => new Promise(() => {}),
    quit: () => calls.push('quit'),
    exit: () => calls.push('exit'),
  });
  const loader = Module as unknown as { _load(request: string, ...rest: unknown[]): unknown };
  const load = loader._load;
  t.mock.method(loader, '_load', function (this: unknown, request: string, ...rest: unknown[]) {
    return request === 'electron' ? { app } : load.call(this, request, ...rest);
  });
  require('../src/backend/index');

  assert.equal(process.env.APPIMAGE, undefined);
  assert.equal(process.env.APPDIR, undefined);
  assert.equal(process.env.LD_LIBRARY_PATH, undefined);

  let held = 0;
  const quit = { preventDefault: () => held++ };
  app.emit('will-quit', quit);
  app.emit('will-quit', quit); // a second request while the first is under way
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(held, 2);
  assert.deepEqual(calls, ['unlock', 'exit']);

  pretend(t, 'win32');
  app.emit('will-quit', quit);
  assert.equal(held, 2);
});
