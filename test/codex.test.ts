import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { latestRollout } from '../src/backend/detect/codexRollout';
import { withEnv } from './platform';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';

function codexHome(t: TestContext) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'swb-codex-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  withEnv(t, { CODEX_HOME: base });
  const project = path.join(base, 'project');
  fs.mkdirSync(project);
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  const day = path.join(base, 'sessions', String(now.getFullYear()), two(now.getMonth() + 1), two(now.getDate()));
  fs.mkdirSync(day, { recursive: true });
  /** @param age seconds since Codex last wrote to it */
  const rollout = (id: string, cwd: string, age: number) => {
    const file = path.join(day, `rollout-${id}.jsonl`);
    fs.writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload: { id, cwd } })}\n`);
    const at = Date.now() / 1000 - age;
    fs.utimesSync(file, at, at);
  };
  return { base, project, rollout, find: (dir: string, taken?: (id: string) => boolean) => latestRollout(dir, Date.now() - 60_000, taken) };
}

test('two Codex sessions in one folder do not claim the same conversation', (t) => {
  const { project, rollout, find } = codexHome(t);
  rollout(A, project, 10);
  rollout(B, project, 1);
  assert.equal(find(project), B);
  assert.equal(find(project, (id) => id === B), A);
  assert.equal(find(project, () => true), null);
});

test('a project opened through a link is recognised, whichever path Codex recorded', (t) => {
  const { base, project, rollout, find } = codexHome(t);
  const link = path.join(base, 'link');
  fs.symlinkSync(project, link, 'junction');
  rollout(A, project, 1);
  assert.equal(find(link), A);
  rollout(B, link, 0);
  assert.equal(find(project), B);
});

test('a folder that no longer exists is compared by name', (t) => {
  const { base, rollout, find } = codexHome(t);
  const gone = path.join(base, 'gone');
  rollout(A, gone, 1);
  assert.equal(find(gone), A);
  assert.equal(find(path.join(base, 'other')), null);
});
