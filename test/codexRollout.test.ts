import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { latestRollout } from '../src/backend/detect/codexRollout';
import { pretend, withEnv } from './platform';

/** A Codex home with one conversation, `id`, held in `cwd` just now. */
function rollout(t: TestContext, cwd: string, id: string) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'swb-codex-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  withEnv(t, { CODEX_HOME: home });
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  const day = path.join(home, 'sessions', String(now.getFullYear()), two(now.getMonth() + 1), two(now.getDate()));
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, 'rollout.jsonl'), `${JSON.stringify({ payload: { id, cwd } })}\n`);
}

test('linux: a Codex conversation is found by its exact folder', (t) => {
  pretend(t, 'linux');
  rollout(t, '/Work/App', 'abc');
  assert.equal(latestRollout('/Work/App/', Date.now()), 'abc');
  assert.equal(latestRollout('/work/app', Date.now()), null);
});

test('windows: the case of the folder does not matter', (t) => {
  pretend(t, 'win32');
  rollout(t, '/Work/App', 'abc');
  assert.equal(latestRollout('/work/APP', Date.now()), 'abc');
});
