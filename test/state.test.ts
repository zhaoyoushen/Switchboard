import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Vault, type SavedSession } from '../src/backend/state';
import { DEFAULT_PREFS } from '../src/common/model';

const session: SavedSession = { id: 's1', agent: 'claude', title: '修复登录', dir: '/repo', resumeToken: 't', memo: { transcript: '/t.jsonl' }, born: 5, extraArgs: '' };

function folder(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swb-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const file = path.join(dir, 'switchboard.json');
  return { dir, file, asideFiles: () => fs.readdirSync(dir).filter((name) => name.includes('.unreadable-')) };
}

function stored(dir: string) {
  const vault = new Vault(dir);
  vault.putSession(session);
  vault.patchPrefs({ alerts: false });
  vault.close();
}

test('what was saved comes back', (t) => {
  const { dir } = folder(t);
  stored(dir);
  const again = new Vault(dir);
  assert.deepEqual(again.sessions, [session]);
  assert.equal(again.prefs.alerts, false);
});

test('a damaged state file is set aside and the copy of the last good start is used', (t) => {
  const { dir, file, asideFiles } = folder(t);
  stored(dir);
  new Vault(dir); // a good start, which makes the copy
  const damaged = fs.readFileSync(file, 'utf8').slice(0, -20);
  fs.writeFileSync(file, damaged);

  const vault = new Vault(dir);
  assert.deepEqual(vault.sessions, [session]);
  vault.patchPrefs({ termFontPx: 15 });
  vault.close();
  assert.equal(asideFiles().length, 1);
  assert.equal(fs.readFileSync(path.join(dir, asideFiles()[0]), 'utf8'), damaged);
});

test('without such a copy the damaged file is still kept', (t) => {
  const { dir, file, asideFiles } = folder(t);
  fs.writeFileSync(file, '');
  const vault = new Vault(dir);
  assert.deepEqual(vault.sessions, []);
  vault.close();
  assert.equal(asideFiles().length, 1);
});

test('the state of a newer version is not overwritten', (t) => {
  const { dir, file, asideFiles } = folder(t);
  const newer = JSON.stringify({ schema: 3, prefs: {}, sessions: [{ id: 'x' }] });
  fs.writeFileSync(file, newer);
  new Vault(dir).close();
  assert.equal(fs.readFileSync(path.join(dir, asideFiles()[0]), 'utf8'), newer);
});

test('values of the wrong kind fall back to defaults, the rest survives', (t) => {
  const { dir, file } = folder(t);
  const sessions = [{ ...session, extraArgs: 5, memo: null, dir: undefined }, { title: 'no id' }, null];
  const prefs = { userAgents: 'x', stockTweaks: null, matrix: { cols: 3, rows: 'x' }, view: 'spiral', rowHeight: 300, future: 1 };
  fs.writeFileSync(file, JSON.stringify({ schema: 2, prefs, sessions }));
  const vault = new Vault(dir);
  assert.deepEqual(vault.sessions, [{ ...session, extraArgs: '', memo: {}, dir: '' }]);
  assert.deepEqual(vault.prefs, { ...DEFAULT_PREFS, matrix: { cols: 3, rows: 2 }, rowHeight: 300, future: 1 });
});

test('nothing is written after closing', (t) => {
  const { dir, file } = folder(t);
  stored(dir);
  const vault = new Vault(dir);
  vault.close();
  const before = fs.readFileSync(file, 'utf8');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  vault.dropSession('s1');
  t.mock.timers.tick(1000);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('the 0.2 state file is still imported, and left alone', (t) => {
  const { dir } = folder(t);
  const old = path.join(dir, 'state.json');
  fs.writeFileSync(old, JSON.stringify({ settings: { notify: false }, sessions: [{ id: 'a', name: 'n', cwd: '/x', claudeSessionId: 'c' }] }));
  const vault = new Vault(dir, [old]);
  assert.equal(vault.prefs.alerts, false);
  assert.equal(vault.sessions[0].resumeToken, 'c');
  assert.ok(fs.existsSync(old));
});
