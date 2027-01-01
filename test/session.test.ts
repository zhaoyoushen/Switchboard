import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type * as NodePty from 'node-pty';
import { CUSTOM_AGENT_TEMPLATE, type SessionView } from '../src/common/model';
import { forgetLocations } from '../src/backend/agents/which';
import { LiveSession, type SessionEnv } from '../src/backend/terminal/session';
import { pretend } from './platform';

// The module object itself: an `import *` would be a read-only view that cannot be mocked.
const pty: typeof NodePty = require('node-pty');

/** A session whose process is a stand-in that records what it is told. */
function fakeSession(t: TestContext) {
  const kills: (string | undefined)[] = [];
  const exits: ((end: { exitCode: number; signal?: number }) => void)[] = [];
  const views: SessionView[] = [];
  const child = {
    onData: () => {},
    onExit: (listener: (typeof exits)[number]) => exits.push(listener),
    kill: (signal?: string) => kills.push(signal),
  };
  t.mock.method(pty, 'spawn', () => child);
  forgetLocations();

  const spec = { ...CUSTOM_AGENT_TEMPLATE, id: 'x', label: 'x', exe: process.execPath };
  const env: SessionEnv = {
    locale: () => 'en',
    say: (key) => key,
    specFor: () => spec,
    hookConfig: () => '',
    remember: () => {},
    onOutput: () => {},
    onChange: (view) => views.push(view),
  };
  const saved = { id: 's', agent: 'x', title: 's', dir: process.cwd(), resumeToken: '', memo: {}, born: 0, extraArgs: '' };
  const session = new LiveSession(saved, env);
  session.start(false);
  const exit = (exitCode: number, signal?: number) => exits.forEach((listener) => listener({ exitCode, signal }));
  return { session, kills, exit, views };
}

test('unix: a closed process that ignores the hangup is killed', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { session, kills } = fakeSession(t);
  pretend(t, 'linux');
  session.halt();
  assert.deepEqual(kills, [undefined]);
  t.mock.timers.tick(3000);
  assert.deepEqual(kills, [undefined, 'SIGKILL']);
});

test('unix: a process that left in time is not killed again', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { session, kills, exit } = fakeSession(t);
  pretend(t, 'linux');
  session.halt();
  exit(0, 1);
  t.mock.timers.tick(3000);
  assert.deepEqual(kills, [undefined]);
});

test('windows: closing kills once, without a signal', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { session, kills } = fakeSession(t);
  pretend(t, 'win32');
  session.halt();
  t.mock.timers.tick(3000);
  assert.deepEqual(kills, [undefined]);
});

test('exit codes are passed on; death by signal is numbered as in a shell', (t) => {
  const plain = fakeSession(t);
  plain.exit(3);
  assert.equal(plain.views.at(-1)?.exitCode, 3);
  const signalled = fakeSession(t);
  signalled.exit(0, 9);
  assert.equal(signalled.views.at(-1)?.exitCode, 137);
});
