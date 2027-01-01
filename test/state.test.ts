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
function failing(t: TestContext, name: 'readFileSync' | 'writeFileSync' | 'copyFileSync', code: string, concerns: (args: unknown[]) => boolean, times = Infinity) {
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
  assert.deepEqual(trouble, { file, why: 'unusable', keptAs: path.join(dir, asideFiles()[0]), source: `${file}.bak`, saving: 'on' });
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
  assert.deepEqual(vault.trouble, { file, why: 'unreadable', keptAs: null, source: `${file}.bak`, saving: 'off' });
  assert.deepEqual(vault.sessions, [session]); // from the copy
  vault.dropSession('s1');
  vault.close();
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(asideFiles(), []);
});

test('an unusable file that cannot be copied is left where it is, and not overwritten', (t) => {
  const { dir, file, asideFiles } = folder(t);
  fs.writeFileSync(file, '{bad');
  const copying = failing(t, 'copyFileSync', 'EPERM', () => true);
  const vault = new Vault(dir);
  assert.deepEqual(vault.trouble, { file, why: 'unusable', keptAs: null, source: null, saving: 'off' });
  vault.putSession(session);
  vault.close();
  assert.equal(fs.readFileSync(file, 'utf8'), '{bad');

  copying.mock.restore();
  const { trouble } = new Vault(dir);
  assert.deepEqual(trouble, { file, why: 'unusable', keptAs: path.join(dir, asideFiles()[0]), source: null, saving: 'on' });
  assert.equal(fs.readFileSync(path.join(dir, asideFiles()[0]), 'utf8'), '{bad');
});

for (const [what, copies] of [['nothing can be written', 0], ['there is only room for the copy', 1]] as const) {
  test(`a damaged file on a full disk, where ${what}: the good copy outlives any number of starts`, (t) => {
    const { dir, file } = folder(t);
    stored(dir);
    new Vault(dir);
    fs.writeFileSync(file, '{bad');
    let room: number = copies;
    const copying = failing(t, 'copyFileSync', 'ENOSPC', () => room-- <= 0);
    const writing = failing(t, 'writeFileSync', 'ENOSPC', () => true);
    for (let start = 0; start < 3; start++) {
      const vault = new Vault(dir);
      assert.deepEqual(vault.sessions, [session]);
      assert.equal(vault.trouble?.saving, vault.trouble?.keptAs ? 'failing' : 'off');
      if (start === 0) assert.equal(vault.trouble?.saving, copies ? 'failing' : 'off');
      vault.patchPrefs({ termFontPx: 20 });
      vault.close();
    }
    copying.mock.restore();
    writing.mock.restore();
    assert.deepEqual(new Vault(dir).sessions, [session]);
    assert.equal(new Vault(dir).trouble, null);
  });
}

test('saving goes on by itself once the disk has room again', (t) => {
  const { dir, file } = folder(t);
  fs.writeFileSync(file, '{bad');
  const writing = failing(t, 'writeFileSync', 'ENOSPC', () => true);
  const vault = new Vault(dir);
  assert.equal(vault.trouble?.saving, 'failing');
  writing.mock.restore();
  vault.putSession(session);
  vault.close();
  assert.deepEqual(new Vault(dir).sessions, [session]);
});

test('a state file that is gone is brought back from the copy', (t) => {
  const { dir, file } = folder(t);
  stored(dir);
  new Vault(dir);
  fs.rmSync(file);
  const vault = new Vault(dir, [path.join(dir, 'state.json')]);
  assert.deepEqual(vault.trouble, { file, why: 'missing', keptAs: null, source: `${file}.bak`, saving: 'on' });
  assert.deepEqual(vault.sessions, [session]);
  assert.equal(new Vault(dir).trouble, null);
});

test('a full disk does not spoil the copy of the last good start', (t) => {
  const { dir, file } = folder(t);
  stored(dir);
  new Vault(dir);
  const copying = t.mock.method(fs, 'copyFileSync', (_from: string, to: string) => {
    fs.writeFileSync(to, '{"sch'); // as far as it got
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
  });
  new Vault(dir);
  copying.mock.restore();
  assert.equal(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')).sessions.length, 1);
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

test('D4: when changes stop getting into the file the user is told once, and saving goes on by itself', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { dir, file } = folder(t);
  stored(dir);
  const vault = new Vault(dir);
  const told: unknown[] = [];
  vault.watchSaving((trouble) => told.push(trouble));
  const writing = failing(t, 'writeFileSync', 'EACCES', () => true);
  for (let n = 0; n < 3; n++) {
    vault.patchPrefs({ termFontPx: 20 + n });
    t.mock.timers.tick(60_000);
  }
  assert.deepEqual(told, [{ file, why: 'unwritable', keptAs: null, source: null, saving: 'failing' }]);
  writing.mock.restore();
  t.mock.timers.tick(15_000); // nothing else has changed meanwhile
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).prefs.termFontPx, 22);

  const again = failing(t, 'writeFileSync', 'EACCES', () => true);
  vault.patchPrefs({ termFontPx: 30 });
  t.mock.timers.tick(60_000);
  assert.equal(told.length, 2, 'a new failure, later on, is news');
  again.mock.restore();
  vault.close();
});

test('D4: a failure that was told at the start is not told again; one before anybody listened is', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { dir, file } = folder(t);
  stored(dir);
  const vault = new Vault(dir);
  const writing = failing(t, 'writeFileSync', 'EACCES', () => true);
  vault.patchPrefs({ termFontPx: 20 });
  t.mock.timers.tick(1000);
  const told: unknown[] = [];
  vault.watchSaving(() => told.push('sound'));
  assert.deepEqual(told, ['sound']);
  vault.close();
  writing.mock.restore();

  fs.writeFileSync(file, '{bad');
  const still = failing(t, 'writeFileSync', 'EACCES', () => true);
  const other = new Vault(dir);
  assert.equal(other.trouble?.saving, 'failing');
  other.watchSaving(() => told.push('damaged'));
  other.patchPrefs({ termFontPx: 20 });
  t.mock.timers.tick(60_000);
  assert.deepEqual(told, ['sound']);
  other.close();
  still.mock.restore();
});

for (const damage of ['damaged', 'gone'] as const) {
  test(`a copy that cannot be read for a while is not replaced when the state file is ${damage}`, (t) => {
    const { dir, file, asideFiles } = folder(t);
    stored(dir);
    new Vault(dir);
    const copy = fs.readFileSync(`${file}.bak`, 'utf8');
    if (damage === 'damaged') fs.writeFileSync(file, '{bad');
    else fs.rmSync(file);

    const reading = failing(t, 'readFileSync', 'EBUSY', ([from]) => from === `${file}.bak`);
    const vault = new Vault(dir);
    assert.deepEqual(vault.trouble, { file, why: damage === 'gone' ? 'missing' : 'unusable', keptAs: null, source: null, unreadCopy: `${file}.bak`, saving: 'off' });
    vault.putSession({ ...session, id: 'new' });
    vault.close();
    reading.mock.restore();
    assert.deepEqual(asideFiles(), []);

    assert.deepEqual(new Vault(dir).sessions, [session]); // the next start finds it, and so does the one after
    assert.deepEqual(new Vault(dir).sessions, [session]);
    assert.equal(fs.readFileSync(`${file}.bak`, 'utf8').includes('"s1"'), copy.includes('"s1"'));
  });
}
