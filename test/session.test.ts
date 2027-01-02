import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type * as NodePty from 'node-pty';
import { CUSTOM_AGENT_TEMPLATE, type AgentSpec, type SessionView } from '../src/common/model';
import { forgetLocations } from '../src/backend/agents/which';
import { LiveSession, type SessionEnv } from '../src/backend/terminal/session';
import type { SavedSession } from '../src/backend/state';
import { pretend, standInProgram } from './platform';

/** Let pending promise callbacks run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

// The module object itself: an `import *` would be a read-only view that cannot be mocked.
const pty: typeof NodePty = require('node-pty');

/** A session whose processes are stand-ins; `signals` and `kills` record what they are told. */
function fakeSession(t: TestContext, overrides: { spec?: Partial<AgentSpec>; saved?: Partial<SavedSession>; resume?: boolean } = {}) {
  type Exit = (end: { exitCode: number; signal?: number }) => void;
  const children: { pid: number; exits: Exit[]; kills: (string | undefined)[]; written: string[] }[] = [];
  const views: SessionView[] = [];
  const remembered: SavedSession[] = [];
  const spawn = t.mock.method(pty, 'spawn', () => {
    const child = { pid: 1_000_000_000 + children.length, exits: [] as Exit[], kills: [] as (string | undefined)[], written: [] as string[] };
    children.push(child);
    return {
      pid: child.pid,
      onData: () => {},
      onExit: (listener: Exit) => child.exits.push(listener),
      kill: (signal?: string) => child.kills.push(signal),
      write: (data: string) => child.written.push(data),
    };
  });

  // The process groups of the stand-ins, as process.kill sees them.
  const gone = new Set<number>();
  const signals: [pid: number, signal: unknown][] = [];
  t.mock.method(process, 'kill', (target: number, signal: unknown) => {
    if (gone.has(Math.abs(target))) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    if (signal !== 0) signals.push([target, signal]);
    return true;
  });
  forgetLocations();

  const spec = { ...CUSTOM_AGENT_TEMPLATE, id: 'x', label: 'x', exe: standInProgram(t), ...overrides.spec };
  const env: SessionEnv = {
    locale: () => 'en',
    say: (key) => key,
    specFor: () => spec,
    hookConfig: () => '',
    tokenTaken: () => false,
    remember: (entry) => remembered.push(entry),
    onOutput: () => {},
    onChange: (view) => views.push(view),
  };
  const saved = { id: 's', agent: 'x', title: 's', dir: process.cwd(), resumeToken: '', memo: {}, born: 0, extraArgs: '', ...overrides.saved };
  const session = new LiveSession(saved, env);
  session.start(overrides.resume ?? false);
  const spawned = () => spawn.mock.callCount();
  /** Process number `n` ends, and its whole group with it unless `othersStay`. */
  const exit = (exitCode: number, signal?: number, n = 0, othersStay = false) => {
    if (!othersStay) gone.add(children[n].pid);
    children[n].exits.forEach((listener) => listener({ exitCode, signal }));
  };
  return { session, children, signals, exit, views, spawned, remembered };
}

const GROUP = -1_000_000_000;

/** Let mocked time pass, with a look at the promises in between. */
async function pass(t: TestContext, ms: number) {
  for (let done = 0; done < ms; done += 50) {
    t.mock.timers.tick(50);
    await settle();
  }
}

test('unix: a closed process that ignores the hangup is killed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { session, signals } = fakeSession(t);
  pretend(t, 'linux');
  void session.close();
  await pass(t, 2900);
  assert.deepEqual(signals, [[GROUP, 'SIGHUP']]);
  await pass(t, 200);
  assert.deepEqual(signals, [[GROUP, 'SIGHUP'], [GROUP, 'SIGKILL']]);
});

test('unix: a process that left in time is not killed again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { session, signals, exit } = fakeSession(t);
  pretend(t, 'linux');
  const closed = session.close();
  exit(0, 1);
  await pass(t, 50);
  await closed;
  await pass(t, 4000);
  assert.deepEqual(signals, [[GROUP, 'SIGHUP']]);
});

test('unix: what a wrapper leaves behind is killed too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { session, signals, exit } = fakeSession(t);
  pretend(t, 'linux');
  void session.close();
  exit(0, 1, 0, true);
  await pass(t, 3100);
  assert.deepEqual(signals, [[GROUP, 'SIGHUP'], [GROUP, 'SIGKILL']]);
});

test('windows: closing kills once, without a signal, and waits for nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { session, children, signals } = fakeSession(t);
  pretend(t, 'win32');
  await session.close(); // although no exit has been reported
  await pass(t, 3100);
  assert.deepEqual(children[0].kills, [undefined]);
  assert.deepEqual(signals, []);
});

test('windows: a restart is immediate, and the late exit of the old process is ignored', (t) => {
  const { session, children, exit, views, spawned } = fakeSession(t);
  pretend(t, 'win32');
  void session.reboot();
  assert.equal(spawned(), 2);
  exit(1, undefined, 0);
  assert.equal(views.some((view) => view.phase === 'ended'), false);
  session.type('hello');
  assert.deepEqual(children[1].written, ['hello']);
});

test('exit codes are passed on; death by signal is numbered as in a shell', (t) => {
  const plain = fakeSession(t);
  plain.exit(3);
  assert.equal(plain.views.at(-1)?.exitCode, 3);
  t.mock.restoreAll();
  const signalled = fakeSession(t);
  signalled.exit(0, 9);
  assert.equal(signalled.views.at(-1)?.exitCode, 137);
});

test('unix: a restart waits for the old process before it starts a new one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { session, exit, spawned, views } = fakeSession(t);
  pretend(t, 'linux');
  void session.reboot();
  void session.reboot(); // an impatient second click changes nothing
  await pass(t, 500);
  assert.equal(spawned(), 1);
  exit(0, 1);
  await pass(t, 100);
  assert.equal(spawned(), 2);
  assert.equal(views.some((view) => view.phase === 'ended'), false);
});

test('unix: a session closed during its restart stays closed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { session, exit, spawned } = fakeSession(t);
  pretend(t, 'linux');
  const rebooted = session.reboot();
  const closed = session.close();
  exit(0, 1);
  await pass(t, 100);
  await Promise.all([rebooted, closed]);
  assert.equal(spawned(), 1);
});

test('unix: closing does not wait for ever', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { session } = fakeSession(t);
  pretend(t, 'linux');
  const closed = session.close();
  await pass(t, 5050);
  await closed;
});

test('a late hook of a process that has ended does not revive the session', (t) => {
  const { session, exit } = fakeSession(t, { spec: { detector: 'hooks' } });
  session.hookEvent({ hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
  assert.equal(session.view.phase, 'working');
  exit(0);
  session.hookEvent({ hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
  assert.equal(session.view.phase, 'ended');
});

const resuming = (t: TestContext) =>
  fakeSession(t, { spec: { detector: 'hooks' }, saved: { resumeToken: 'old', memo: { transcript: __filename } }, resume: true });

test('a conversation that cannot be resumed is replaced by a fresh one', (t) => {
  const { session, exit, spawned } = resuming(t);
  exit(1);
  assert.equal(spawned(), 2);
  assert.notEqual(session.view.resumeToken, 'old');
  assert.equal(session.memo.transcript, '');
});

test('the conversation is kept when the fresh start fails just the same', (t) => {
  const { session, exit, spawned, remembered } = resuming(t);
  exit(1);
  exit(1, undefined, 1);
  assert.equal(spawned(), 2);
  assert.equal(session.view.phase, 'ended');
  assert.equal(remembered.at(-1)?.resumeToken, 'old');
  assert.equal(remembered.at(-1)?.memo.transcript, __filename);
});

for (const [what, code, signal] of [['a signal', 0, 15], ['the exit code for one', 143, undefined]] as const) {
  test(`unix: ${what} right after resuming does not give up the conversation`, (t) => {
    pretend(t, 'linux');
    const { session, exit, spawned } = resuming(t);
    exit(code, signal);
    assert.equal(spawned(), 1);
    assert.equal(session.view.resumeToken, 'old');
  });
}

test('windows: a high exit code right after resuming is a failure like any other', (t) => {
  pretend(t, 'win32');
  const { exit, spawned } = resuming(t);
  exit(143);
  assert.equal(spawned(), 2);
});
