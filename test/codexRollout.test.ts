import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { recordedThread } from '../src/backend/detect/codexRollout';
import { pretend, withEnv } from './platform';

const A = '01a2d386-4da5-7871-a650-7e0e60000001';
const B = '01a2d386-4da5-7871-a650-7e0e60000002';
const START = A.slice(0, 29);

/** An empty Codex home and a function that files a conversation in it. */
function codexHome(t: TestContext) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'swb-codex-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  withEnv(t, { CODEX_HOME: base });
  const day = path.join(base, 'sessions', '2026', '12', '31');
  fs.mkdirSync(day, { recursive: true });
  const project = path.join(base, 'project');
  fs.mkdirSync(project);
  const file = (id: string) => path.join(day, `rollout-2026-12-31T10-00-00-${id}.jsonl`);
  const record = (id: string, cwd: string, more: object = {}) =>
    fs.writeFileSync(file(id), `${JSON.stringify({ type: 'session_meta', payload: { id, cwd, ...more } })}\n{"type":"event"}\n`);
  return { base, project, file, record };
}

test('D2: a header of any length is read, as real ones exceed 20 KB', (t) => {
  const { project, record } = codexHome(t);
  for (const length of [21_500, 65_536, 300_000]) {
    record(A, project, { base_instructions: { text: '说'.repeat(length / 3) } });
    assert.deepEqual(recordedThread(START, project), { id: A, here: true }, `${length} bytes`);
  }
});

test('the conversation is told by its id, not by its folder or its time', (t) => {
  const { base, project, record } = codexHome(t);
  record(A, project);
  record('99999999-4da5-7871-a650-7e0e60000001', project);
  assert.equal(recordedThread(START, project)?.id, A);
  assert.deepEqual(recordedThread(START, base), { id: A, here: false });
  assert.equal(recordedThread('88888888-4da5-7871-a650-7e0e6', project), null);
});

test('an id that fits two conversations, or a file that says otherwise, is not relied on', (t) => {
  const { project, record, file } = codexHome(t);
  fs.writeFileSync(file(A), `${JSON.stringify({ payload: { id: B, cwd: project } })}\n`);
  assert.equal(recordedThread(A, project), null, 'the header names another conversation');
  fs.writeFileSync(file(A), 'not json\n');
  assert.equal(recordedThread(A, project), null, 'damaged');
  record(A, project);
  record(B, project);
  assert.equal(recordedThread(START, project), null, 'two with the same beginning');
  assert.equal(recordedThread(B, project)?.id, B);
});

test('a project opened through a link is recognised, whichever path Codex recorded', (t) => {
  const { base, project, record } = codexHome(t);
  const link = path.join(base, 'link');
  fs.symlinkSync(project, link, 'junction');
  record(A, project);
  assert.equal(recordedThread(A, link)?.here, true);
  record(A, link);
  assert.equal(recordedThread(A, project)?.here, true);
});

test('a folder that no longer exists is compared by name', (t) => {
  const { base, record } = codexHome(t);
  const gone = path.join(base, 'gone');
  record(A, gone);
  assert.equal(recordedThread(A, gone)?.here, true);
  assert.equal(recordedThread(A, path.join(base, 'other'))?.here, false);
});

test('the case of the folder matters on Linux and not on Windows', (t) => {
  const { record } = codexHome(t);
  record(A, '/Work/App');
  pretend(t, 'linux');
  assert.equal(recordedThread(A, '/Work/App/')?.here, true);
  assert.equal(recordedThread(A, '/work/app')?.here, false);
  pretend(t, 'win32');
  assert.equal(recordedThread(A, '/work/APP')?.here, true);
});
