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
function failing(t: TestContext, name: 'readFileSync' | 'writeFileSync' | 'copyFileSync' | 'renameSync', code: string, concerns: (args: unknown[]) => boolean, times = Infinity) {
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
  assert.deepEqual(trouble, { file, why: 'unusable', keptAs: path.join(dir, asideFiles()[0]), source: `${file}.bak`, saving: 'on', unread: [], recovered: [] });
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
  assert.deepEqual(vault.trouble, { file, why: 'unreadable', keptAs: null, source: `${file}.bak`, saving: 'off', unread: [], recovered: [] });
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
  assert.deepEqual(vault.trouble, { file, why: 'unusable', keptAs: null, source: null, saving: 'off', unread: [], recovered: [] });
  vault.putSession(session);
  vault.close();
  assert.equal(fs.readFileSync(file, 'utf8'), '{bad');

  copying.mock.restore();
  const { trouble } = new Vault(dir);
  assert.deepEqual(trouble, { file, why: 'unusable', keptAs: path.join(dir, asideFiles()[0]), source: null, saving: 'on', unread: [], recovered: [] });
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
  assert.deepEqual(vault.trouble, { file, why: 'missing', keptAs: null, source: `${file}.bak`, saving: 'on', unread: [], recovered: [] });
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

/** Makes one file unusable for reading, and for renaming too if `held`, under whatever name it has. */
function blocked(t: TestContext, file: string, code: string, held: boolean) {
  const { ino } = fs.statSync(file, { bigint: true });
  const isIt = (name: unknown) => fs.statSync(String(name), { bigint: true, throwIfNoEntry: false })?.ino === ino;
  const mocks = [failing(t, 'readFileSync', code, ([from]) => isIt(from)), failing(t, 'copyFileSync', code, ([from]) => isIt(from))];
  if (held) mocks.push(failing(t, 'renameSync', code, ([from, to]) => isIt(from) || isIt(to)));
  return () => mocks.forEach((m) => m.mock.restore());
}

const breakages = {
  damaged: (file: string) => fs.writeFileSync(file, '{bad'),
  newer: (file: string) => fs.writeFileSync(file, JSON.stringify({ schema: 3, prefs: {}, sessions: [{ id: 'x' }] })),
  missing: (file: string) => fs.rmSync(file),
  unreadable: () => {},
};
const starts = 4;
for (const [state, spoil] of Object.entries(breakages)) {
  for (const [code, held] of [['EACCES', false], ['EBUSY', false], ['EBUSY', true], ['EPERM', true]] as const) {
    for (const spell of [starts, 1]) {
      const what = `${state} state file, copy unreadable (${code}) on ${spell === 1 ? 'the first start only' : 'every start'}${held ? ' and not to be renamed' : ''}`;
      test(`nothing saved is lost: ${what}`, (t) => {
        const { dir, file } = folder(t);
        t.mock.method(Atomics, 'wait', () => 'timed-out');
        const backup = `${file}.bak`;
        stored(dir);
        new Vault(dir);
        const saved = fs.readFileSync(backup, 'utf8');
        spoil(file);
        const spoilt = state === 'missing' ? null : fs.readFileSync(file, 'utf8');
        const freeCopy = blocked(t, backup, code, held);
        const freeFile = state === 'unreadable' ? blocked(t, file, code, held) : () => {};
        const contents = () => fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), 'utf8'));

        const writes = !held && state !== 'unreadable';
        const added: string[] = [];
        for (let n = 1; n <= spell; n++) {
          const vault = new Vault(dir, [path.join(dir, 'state.json')]);
          assert.ok(vault.trouble, `start ${n} says nothing`);
          const { why, unread, saving } = vault.trouble;
          assert.equal(why, writes && n > 1 ? 'none' : state === 'damaged' || state === 'newer' ? 'unusable' : state);
          assert.equal(saving, writes ? 'on' : 'off');
          assert.equal(unread.length, 1);
          assert.equal(unread[0] === backup, !writes);
          assert.ok(fs.existsSync(unread[0]));
          assert.deepEqual(vault.sessions.map((s) => s.id), added);
          vault.putSession({ ...session, id: `new${n}` });
          vault.patchPrefs({ termFontPx: 20 });
          vault.close();
          if (writes) added.push(`new${n}`);
        }
        freeFile(); // the later one first: each puts back what it found
        freeCopy();
        assert.ok(contents().includes(saved), 'the copy is gone');
        if (spoilt) assert.ok(contents().includes(spoilt), 'the state file is gone');

        for (let n = 1; n <= starts; n++) {
          const vault = new Vault(dir);
          assert.deepEqual(vault.sessions.map((s) => s.id), n < 3 ? ['s1', ...added] : added, `start ${n} afterwards`);
          assert.equal(vault.prefs.alerts, false);
          assert.equal(vault.prefs.termFontPx, writes ? 20 : DEFAULT_PREFS.termFontPx);
          if (n > 1 || state === 'unreadable') assert.equal(vault.trouble, null);
          else if (!writes) assert.equal(vault.trouble?.source, backup);
          else {
            assert.deepEqual([vault.trouble?.why, vault.trouble?.unread, vault.trouble?.recovered.length], ['none', [], 1]);
            assert.equal(fs.readFileSync(vault.trouble!.recovered[0], 'utf8'), saved);
          }
          if (n === 2) vault.dropSession('s1'); // deleted for good
          vault.close();
        }
      });
    }
  }
}

test('what was set up before and after an unreadable copy is brought together', (t) => {
  const { dir, file } = folder(t);
  const agent = (id: string, label: string) => ({ id, label, exe: id });
  const disk = (prefs: object) => JSON.stringify({ schema: 2, prefs, sessions: [session, { ...session, id: 's2', title: 'old' }] });
  const old = disk({ locale: 'zh', rowHeight: 500, termFontPx: 15, userAgents: [agent('a', 'old'), agent('b', 'old')], stockTweaks: { claude: { exe: 'c' } }, extraProjects: ['/a', '/b'], sessionOrder: ['s2', 's1'] });
  fs.writeFileSync(`${file}.bak-waiting-1`, old);
  fs.writeFileSync(file, JSON.stringify({ schema: 2, prefs: { locale: 'en', termFontPx: 20, userAgents: [agent('b', 'new')], stockTweaks: { codex: { exe: 'd' } }, extraProjects: ['/b', '/c'] }, sessions: [{ ...session, id: 's2', title: 'new' }] }));
  const { prefs, sessions } = new Vault(dir);
  assert.deepEqual(sessions.map((s) => `${s.id} ${s.title}`), ['s1 修复登录', 's2 new']);
  assert.deepEqual(prefs.userAgents.map((a) => `${a.id} ${a.label}`), ['a old', 'b new']);
  assert.deepEqual([prefs.locale, prefs.rowHeight, prefs.termFontPx], ['zh', 500, 20]);
  assert.deepEqual(prefs.stockTweaks, { claude: { exe: 'c' }, codex: { exe: 'd' } });
  assert.deepEqual([prefs.extraProjects, prefs.sessionOrder], [['/a', '/b', '/c'], ['s2', 's1']]);
  const next = new Vault(dir); // the app was killed, without another save
  assert.deepEqual([next.trouble, next.sessions, next.prefs], [null, sessions, prefs]);
});

test('a copy read again on a full disk is added once there is room', (t) => {
  const { dir, file } = folder(t);
  stored(dir);
  fs.renameSync(file, `${file}.bak-waiting-1`);
  const writing = failing(t, 'writeFileSync', 'ENOSPC', () => true);
  for (let n = 0; n < 3; n++) {
    const vault = new Vault(dir);
    assert.deepEqual([vault.sessions, vault.trouble?.saving], [[session], 'failing']);
    vault.close();
    assert.ok(fs.existsSync(`${file}.bak-waiting-1`));
  }
  writing.mock.restore();
  assert.equal(new Vault(dir).trouble?.saving, 'on');
  const last = new Vault(dir);
  assert.deepEqual([last.sessions, last.trouble], [[session], null]);
});
