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
  assert.equal(again.trouble, null);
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
  assert.equal(vault.trouble?.source, null);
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

/** Make `name` of fs fail with `code` for files that `concerns` picks, `times` times. */
function failing(t: TestContext, name: 'readFileSync' | 'renameSync' | 'copyFileSync', code: string, concerns: (args: unknown[]) => boolean, times = Infinity) {
  const real = fs[name] as (...args: unknown[]) => unknown;
  return t.mock.method(fs, name, (...args: unknown[]) => {
    if (concerns(args) && times-- > 0) throw Object.assign(new Error(code), { code });
    return real(...args);
  });
}

test('what was brought back from the copy is saved at once', (t) => {
  const { dir, file, asideFiles } = folder(t);
  stored(dir);
  new Vault(dir);
  fs.writeFileSync(file, '{bad');
  const { trouble } = new Vault(dir); // and then the app is killed, without another save
  assert.deepEqual(trouble, { file, why: 'unusable', keptAs: path.join(dir, asideFiles()[0]), source: `${file}.bak` });
  const next = new Vault(dir);
  assert.deepEqual(next.sessions, [session]);
  assert.equal(next.trouble, null);
  assert.equal(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')).sessions.length, 1);
  assert.equal(asideFiles().length, 1);
});

test('a sound file that is briefly in use is read a moment later', (t) => {
  const { dir, file, asideFiles } = folder(t);
  stored(dir);
  new Vault(dir);
  const second = new Vault(dir);
  second.putSession({ ...session, id: 's2' });
  second.close();
  failing(t, 'readFileSync', 'EBUSY', ([from]) => from === file, 2);
  const vault = new Vault(dir);
  assert.equal(vault.sessions.length, 2);
  assert.equal(vault.trouble, null);
  assert.deepEqual(asideFiles(), []);
});

test('a file that cannot be read is not taken for a damaged one, and is left alone', (t) => {
  const { dir, file, asideFiles } = folder(t);
  stored(dir);
  new Vault(dir);
  const before = fs.readFileSync(file, 'utf8');
  const reading = failing(t, 'readFileSync', 'EACCES', ([from]) => from === file);
  const vault = new Vault(dir);
  reading.mock.restore();
  assert.deepEqual(vault.trouble, { file, why: 'unreadable', keptAs: null, source: `${file}.bak` });
  assert.deepEqual(vault.sessions, [session]); // from the copy
  vault.dropSession('s1');
  vault.close();
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(asideFiles(), []);
});

test('an unusable file that cannot be copied is renamed; when that fails too it is not overwritten', (t) => {
  const { dir, file, asideFiles } = folder(t);
  const aside = ([, to]: unknown[]) => String(to).includes('.unreadable-');
  fs.writeFileSync(file, '{bad');
  failing(t, 'copyFileSync', 'EPERM', aside);
  const renaming = failing(t, 'renameSync', 'EPERM', aside);
  const vault = new Vault(dir);
  assert.deepEqual(vault.trouble, { file, why: 'unusable', keptAs: null, source: null });
  vault.putSession(session);
  vault.close();
  assert.equal(fs.readFileSync(file, 'utf8'), '{bad');

  renaming.mock.restore();
  const { trouble } = new Vault(dir);
  assert.deepEqual(trouble, { file, why: 'unusable', keptAs: path.join(dir, asideFiles()[0]), source: null });
  assert.equal(fs.readFileSync(path.join(dir, asideFiles()[0]), 'utf8'), '{bad');
});

test('fields of the wrong kind in an agent are left out, one by one', (t) => {
  const { dir, file } = folder(t);
  const stockTweaks = { claude: { exe: 5, baseArgs: '-v', settleMs: '1' }, codex: 'x' };
  const userAgents = [{ id: 'a', label: 'A', exe: 'a', baseArgs: 7, promptPattern: null, future: 1 }];
  fs.writeFileSync(file, JSON.stringify({ schema: 2, prefs: { stockTweaks, userAgents }, sessions: [] }));
  const { prefs } = new Vault(dir);
  assert.deepEqual(prefs.stockTweaks, { claude: { baseArgs: '-v' } });
  assert.deepEqual(prefs.userAgents, [{ id: 'a', label: 'A', exe: 'a', future: 1 }]);
});

test('a first start has no trouble to tell of', (t) => {
  const { dir } = folder(t);
  assert.equal(new Vault(dir, [path.join(dir, 'state.json')]).trouble, null);
});

test('what an earlier version left is named when it takes the place of a damaged file', (t) => {
  const { dir, file } = folder(t);
  const old = path.join(dir, 'state.json');
  fs.writeFileSync(old, JSON.stringify({ sessions: [{ id: 'a', name: 'n', cwd: '/x' }] }));
  fs.writeFileSync(file, '{bad');
  assert.equal(new Vault(dir, [old]).trouble?.source, old);
});
