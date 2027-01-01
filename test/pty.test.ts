import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CUSTOM_AGENT_TEMPLATE } from '../src/common/model';
import { LiveSession, type SessionEnv } from '../src/backend/terminal/session';

// Real processes on a real pty: what these tests are about cannot be learned from a stand-in.

function realSession(script: string) {
  let output = '';
  let ready = () => {};
  const started = new Promise<void>((resolve) => (ready = resolve));
  const spec = { ...CUSTOM_AGENT_TEMPLATE, id: 'x', label: 'x', exe: process.execPath, baseArgs: `-e "${script}"` };
  const env: SessionEnv = {
    locale: () => 'en',
    say: (key) => key,
    specFor: () => spec,
    hookConfig: () => '',
    remember: () => {},
    onOutput: (_id, data) => {
      output += data;
      if (/pid=\d+;/.test(output)) ready();
    },
    onChange: () => {},
  };
  const saved = { id: 's', agent: 'x', title: 's', dir: process.cwd(), resumeToken: '', memo: {}, born: 0, extraArgs: '' };
  const session = new LiveSession(saved, env);
  session.start(false);
  return { session, started, pid: () => Number(/pid=(\d+);/.exec(output)?.[1]) };
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const IDLE = 'setInterval(Object,1000);console.log(`pid=${process.pid};`)';

test('a closed session is reported gone, promptly, and really is', async () => {
  const { session, started, pid } = realSession(IDLE);
  await started;
  assert.ok(alive(pid()));
  const before = Date.now();
  await session.close();
  assert.ok(Date.now() - before < 2500, `took ${Date.now() - before} ms`);
  assert.equal(alive(pid()), false);
});

test('a process that ignores the hangup is gone as well', async () => {
  const { session, started, pid } = realSession(`process.on('SIGHUP',Object);${IDLE}`);
  await started;
  await session.close();
  assert.equal(alive(pid()), false);
});
