import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CUSTOM_AGENT_TEMPLATE } from '../src/common/model';
import { LiveSession, type SessionEnv } from '../src/backend/terminal/session';

// Real processes on a real pty: what these tests are about cannot be learned from a stand-in.

const options = { skip: process.platform === 'win32' ? 'about Unix signals' : false };

function realSession(script: string, exe = process.execPath) {
  let output = '';
  let ready = () => {};
  const started = new Promise<void>((resolve) => (ready = resolve));
  const spec = { ...CUSTOM_AGENT_TEMPLATE, id: 'x', label: 'x', exe, baseArgs: `-e "${script}"` };
  const env: SessionEnv = {
    locale: () => 'en',
    say: (key) => key,
    specFor: () => spec,
    hookConfig: () => '',
    tokenTaken: () => false,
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
  const pids = () => Array.from(output.matchAll(/pid=(\d+);/g), (match) => Number(match[1]));
  return { session, started, pids, pid: () => pids()[0] };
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

test('a closed session is reported gone, promptly, and really is', options, async () => {
  const { session, started, pid } = realSession(IDLE);
  await started;
  assert.ok(alive(pid()));
  const before = Date.now();
  await session.close();
  assert.ok(Date.now() - before < 2500, `took ${Date.now() - before} ms`);
  assert.equal(alive(pid()), false);
});

test('a process that ignores the hangup is gone as well', options, async () => {
  const { session, started, pid } = realSession(`process.on('SIGHUP',Object);${IDLE}`);
  await started;
  await session.close();
  assert.equal(alive(pid()), false);
});

test('a program behind a wrapper script is gone as well', options, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swb-pty-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wrapper = path.join(dir, 'agent.sh');
  fs.writeFileSync(wrapper, `#!/bin/sh\n"${process.execPath}" "$@"\necho wrapper done\n`, { mode: 0o755 });
  const { session, started, pid } = realSession(`process.on('SIGHUP',Object);${IDLE}`, wrapper);
  await started;
  await session.close();
  assert.equal(alive(pid()), false);
});

test('after a restart only the new process is there, and it was not started before the old one had left', options, async () => {
  const slow = `process.on('SIGHUP',()=>setTimeout(process.exit,600));${IDLE}`;
  const { session, started, pids } = realSession(slow);
  await started;
  const [old] = pids();
  const rebooted = session.reboot();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(alive(old));
  assert.equal(pids().length, 1);
  await rebooted;
  assert.equal(alive(old), false);
  while (pids().length < 2) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(alive(pids()[1]));
  await session.close();
  assert.equal(alive(pids()[1]), false);
});
