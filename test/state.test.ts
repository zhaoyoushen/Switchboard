import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { Vault, type SavedSession } from '../src/backend/state';
import { agentSpec, storeAgent } from '../src/backend/agents/catalog';
import { DEFAULT_PREFS, type AgentSpec, type Prefs } from '../src/common/model';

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
  assert.deepEqual(trouble, { file, why: 'unusable', keptAs: path.join(dir, asideFiles()[0]), source: `${file}.bak`, saving: 'on', unread: [], unusable: [], recovered: [] });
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
  assert.deepEqual(vault.trouble, { file, why: 'unreadable', keptAs: null, source: `${file}.bak`, saving: 'off', unread: [], unusable: [], recovered: [] });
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
  assert.deepEqual(vault.trouble, { file, why: 'unusable', keptAs: null, source: null, saving: 'off', unread: [], unusable: [], recovered: [] });
  vault.putSession(session);
  vault.close();
  assert.equal(fs.readFileSync(file, 'utf8'), '{bad');

  copying.mock.restore();
  const { trouble } = new Vault(dir);
  assert.deepEqual(trouble, { file, why: 'unusable', keptAs: path.join(dir, asideFiles()[0]), source: null, saving: 'on', unread: [], unusable: [], recovered: [] });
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
  assert.deepEqual(vault.trouble, { file, why: 'missing', keptAs: null, source: `${file}.bak`, saving: 'on', unread: [], unusable: [], recovered: [] });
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

/** Makes the files unusable for reading, and for renaming too if `held`, under whatever name they have. Once per test: mocks of mocks outlive it. */
function blocked(t: TestContext, files: string[], code: string, held: boolean) {
  const inodes = files.map((file) => fs.statSync(file, { bigint: true }).ino);
  const isIt = (name: unknown) => inodes.some((ino) => fs.statSync(String(name), { bigint: true, throwIfNoEntry: false })?.ino === ino);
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
const ancient = JSON.stringify({ sessions: [{ id: 'ancient', name: 'n', cwd: '/x' }] });
const ids = (vault: Vault) => vault.sessions.map((s) => s.id);
for (const [state, spoil] of Object.entries(breakages)) {
  for (const [code, held] of [['EACCES', false], ['EBUSY', false], ['EBUSY', true], ['EPERM', true]] as const) {
    for (const spell of [starts, 1]) {
      const what = `${state} state file, copy unreadable (${code}) on ${spell === 1 ? 'the first start only' : 'every start'}${held ? ' and not to be renamed' : ''}`;
      test(`nothing saved is lost: ${what}`, (t) => {
        const { dir, file, asideFiles } = folder(t);
        t.mock.method(Atomics, 'wait', () => 'timed-out');
        const backup = `${file}.bak`;
        stored(dir);
        new Vault(dir);
        const saved = fs.readFileSync(backup, 'utf8');
        fs.writeFileSync(path.join(dir, 'state.json'), ancient);
        spoil(file);
        const spoilt = state === 'missing' ? null : fs.readFileSync(file, 'utf8');
        const free = blocked(t, state === 'unreadable' ? [backup, file] : [backup], code, held);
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
          assert.deepEqual(vault.sessions.map((s) => s.id), added); // and nothing from the 0.2 file, which is older than the copy
          if (held) assert.deepEqual(asideFiles(), []);
          vault.putSession({ ...session, id: `new${n}` });
          vault.patchPrefs({ termFontPx: 20 });
          vault.close();
          if (writes) added.push(`new${n}`);
        }
        free();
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

for (const [state, spoil] of Object.entries(breakages)) {
  for (const content of ['damaged', 'newer'] as const) {
    for (const code of ['', 'EBUSY', 'EPERM']) {
      test(`a copy of no use is kept: ${state} state file, ${content} copy${code && `, not to be renamed (${code})`}`, (t) => {
        const { dir, file, asideFiles } = folder(t);
        t.mock.method(Atomics, 'wait', () => 'timed-out');
        const backup = `${file}.bak`;
        stored(dir);
        breakages[content](backup);
        fs.appendFileSync(backup, ' '); // not the same as the state file
        const original = fs.readFileSync(backup, 'utf8');
        spoil(file);
        const closed = state === 'unreadable' ? [failing(t, 'readFileSync', 'EACCES', ([from]) => from === file)] : [];
        if (code) closed.push(failing(t, 'renameSync', code, (names) => names.includes(backup)));
        const copies = () => fs.readdirSync(dir).filter((name) => name.includes('.bak') && fs.readFileSync(path.join(dir, name), 'utf8') === original);

        const writes = !code && state !== 'unreadable';
        const added: string[] = [];
        const run = (n: number, kept: boolean) => {
          const vault = new Vault(dir);
          assert.deepEqual(ids(vault), added);
          if (kept && n > 1) assert.equal(vault.trouble, null, `start ${n}: told again`);
          else {
            const { why, unread, unusable, saving } = vault.trouble!;
            assert.deepEqual([why, unread, saving], [state === 'newer' ? 'unusable' : state === 'damaged' ? 'unusable' : state, [], kept ? 'on' : 'off']);
            assert.equal(unusable.length, 1);
            assert.equal(unusable[0] === backup, !kept);
            assert.equal(fs.readFileSync(unusable[0], 'utf8'), original);
            if (!kept) assert.deepEqual(asideFiles(), []);
          }
          vault.told(); // the page has shown it
          vault.putSession({ ...session, id: `new${added.length}` });
          vault.close();
          if (kept) added.push(`new${added.length}`);
          assert.equal(copies().length, 1, `start ${n}: the copy is gone`);
        };
        for (let n = 1; n <= starts; n++) run(n, writes);
        for (const mock of closed) mock.mock.restore();
        if (state === 'unreadable') assert.deepEqual([ids(new Vault(dir)), new Vault(dir).trouble], [['s1'], null]);
        else if (code) for (let n = 1; n <= starts; n++) run(n, true);
      });
    }
  }
}

const withSessions = (...names: string[]) => JSON.stringify({ schema: 2, prefs: {}, sessions: names.map((id) => ({ ...session, id })) });

test('a copy that cannot be renamed after it was added is added once only', (t) => {
  const { dir, file } = folder(t);
  const waiting = `${file}.bak-waiting-1`;
  fs.writeFileSync(waiting, withSessions('s1', 's2'));
  const renaming = failing(t, 'renameSync', 'EBUSY', ([from]) => from === waiting);
  const first = new Vault(dir);
  assert.deepEqual([ids(first), first.trouble?.recovered], [['s1', 's2'], [waiting]]);
  first.dropSession('s1');
  first.close();
  for (let n = 0; n < starts; n++) {
    const vault = new Vault(dir);
    assert.deepEqual([ids(vault), vault.trouble], [['s2'], null]);
    vault.patchPrefs({ termFontPx: 20 + n });
    vault.close();
  }
  renaming.mock.restore();
  new Vault(dir).close();
  assert.deepEqual([fs.existsSync(waiting), fs.existsSync(`${file}.bak-restored-1`)], [false, true]);
  assert.equal('settledCopies' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
  assert.deepEqual([ids(new Vault(dir)), new Vault(dir).trouble], [['s2'], null]);
});

test('a copy added on a full disk is not added again when saving worked later in that run', (t) => {
  const { dir, file } = folder(t);
  fs.writeFileSync(`${file}.bak-waiting-1`, withSessions('s1', 's2'));
  const writing = failing(t, 'writeFileSync', 'ENOSPC', () => true);
  const first = new Vault(dir);
  assert.deepEqual([ids(first), first.trouble?.saving], [['s1', 's2'], 'failing']);
  writing.mock.restore();
  first.dropSession('s1');
  first.close();
  for (let n = 0; n < starts; n++) {
    const vault = new Vault(dir);
    assert.deepEqual([ids(vault), vault.trouble], [['s2'], null]);
    vault.close();
  }
});

for (const content of ['damaged', 'newer'] as const) {
  for (const held of [false, true]) {
    test(`a ${content} copy that can be opened at last is told of once, and kept${held ? ', even if it cannot be renamed' : ''}`, (t) => {
      const { dir, file } = folder(t);
      stored(dir);
      const waiting = `${file}.bak-waiting-1`;
      breakages[content](waiting);
      const original = fs.readFileSync(waiting, 'utf8');
      if (held) failing(t, 'renameSync', 'EBUSY', ([from]) => from === waiting);
      const kept = held ? waiting : `${file}.bak-unusable-1`;
      const first = new Vault(dir);
      assert.deepEqual(first.trouble, { file, why: 'none', keptAs: null, source: null, unread: [], unusable: [kept], recovered: [], saving: 'on' });
      first.told();
      first.close();
      for (let n = 0; n < starts; n++) {
        const vault = new Vault(dir);
        assert.deepEqual([ids(vault), vault.trouble], [['s1'], null]);
        vault.close();
        assert.equal(fs.readFileSync(kept, 'utf8'), original);
      }
    });
  }
}

test('copies set aside at the same moment do not replace each other', (t) => {
  const { dir, file } = folder(t);
  t.mock.method(Atomics, 'wait', () => 'timed-out');
  t.mock.method(Date, 'now', () => 17);
  const named = (kind: string) => fs.readdirSync(dir).filter((name) => name.includes(kind)).map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).sort();
  for (const content of ['{1', '{2', '{3']) {
    fs.rmSync(file, { force: true });
    fs.writeFileSync(`${file}.bak`, content);
    new Vault(dir);
  }
  assert.deepEqual(named('.bak-unusable-'), ['{1', '{2', '{3']);

  fs.writeFileSync(`${file}.bak-restored-17`, 'an earlier one');
  const reading = failing(t, 'readFileSync', 'EBUSY', ([from]) => String(from).includes('.bak'));
  for (const id of ['a', 'b', 'c']) {
    fs.rmSync(file, { force: true });
    fs.writeFileSync(`${file}.bak`, withSessions(id));
    new Vault(dir);
  }
  reading.mock.restore();
  assert.equal(named('.bak-waiting-').length, 3);
  assert.deepEqual(ids(new Vault(dir)).sort(), ['a', 'b', 'c']);
  assert.equal(named('.bak-restored-').length, 4);
  assert.ok(named('.bak-restored-').includes('an earlier one'));
});

test('of several copies the latest counts where they differ', (t) => {
  const { dir, file } = folder(t);
  const disk = (title: string, prefs: object) => JSON.stringify({ schema: 2, prefs, sessions: [{ ...session, title }, { ...session, id: title }] });
  fs.writeFileSync(`${file}.bak-waiting-1`, disk('old', { locale: 'en', termFontPx: 15, rowHeight: 500 }));
  fs.writeFileSync(`${file}.bak-waiting-2`, disk('new', { locale: 'zh', termFontPx: 20 }));
  const { sessions, prefs } = new Vault(dir);
  assert.deepEqual(sessions.map((s) => `${s.id} ${s.title}`), ['old 修复登录', 's1 new', 'new 修复登录']);
  assert.deepEqual([prefs.locale, prefs.termFontPx, prefs.rowHeight], ['zh', 20, 500]);
});

test('a list of settled copies that makes no sense is left out', (t) => {
  const { dir, file } = folder(t);
  for (const settledCopies of [5, null, {}, [7, null]]) {
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(withSessions('s1')), settledCopies }));
    const vault = new Vault(dir);
    assert.deepEqual([ids(vault), vault.trouble], [['s1'], null]);
    vault.close();
    assert.equal('settledCopies' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
  }
});

test('a copy of no use is told of until the user has seen it, whenever the app was interrupted', (t) => {
  for (const left of ['only the renamed copy', 'the new state file as well', 'a damaged state file']) {
    const { dir, file } = folder(t);
    fs.writeFileSync(`${file}.bak`, '{bad');
    if (left === 'a damaged state file') fs.writeFileSync(file, '{also bad');
    new Vault(dir); // killed before the page was there
    if (left === 'only the renamed copy') fs.rmSync(file);
    const [copy] = fs.readdirSync(dir).filter((name) => name.includes('.bak-unusable-')).map((name) => path.join(dir, name));
    for (let n = 0; n < 2; n++) {
      const vault = new Vault(dir);
      assert.deepEqual([vault.trouble?.unusable, vault.trouble?.saving], [[copy], 'on'], left);
      if (n) vault.told();
      vault.close();
    }
    for (let n = 0; n < 2; n++) {
      const vault = new Vault(dir);
      assert.equal(vault.trouble, null, left);
      vault.close();
    }
    fs.rmSync(copy); // then it need not be remembered either
    new Vault(dir).close();
    assert.equal('settledCopies' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
  }
});

test('a copy of no use that was told of before it could be renamed is not told of again under its new name', (t) => {
  const { dir, file } = folder(t);
  stored(dir);
  const waiting = `${file}.bak-waiting-1`;
  fs.writeFileSync(waiting, '{bad');
  const renaming = failing(t, 'renameSync', 'EBUSY', ([from]) => from === waiting);
  const first = new Vault(dir);
  first.told();
  first.close();
  renaming.mock.restore();
  for (let n = 0; n < 3; n++) {
    const vault = new Vault(dir);
    assert.equal(vault.trouble, null);
    vault.close();
  }
  assert.ok(fs.existsSync(`${file}.bak-unusable-1`));
});

test('copies that become readable one after the other leave the language of the latest', (t) => {
  const { dir, file } = folder(t);
  const disk = (locale: string, id: string) => JSON.stringify({ schema: 2, prefs: { locale }, sessions: [{ ...session, id }] });
  fs.writeFileSync(file, disk('en', 'now'));
  fs.writeFileSync(`${file}.bak-waiting-1`, disk('en', 'older'));
  fs.writeFileSync(`${file}.bak-waiting-2`, disk('zh', 'newer'));
  t.mock.method(Atomics, 'wait', () => 'timed-out');
  const reading = failing(t, 'readFileSync', 'EBUSY', ([from]) => from === `${file}.bak-waiting-1`);
  const first = new Vault(dir);
  assert.deepEqual([first.prefs.locale, ids(first)], ['zh', ['newer', 'now']]);
  first.close();
  reading.mock.restore();
  const second = new Vault(dir);
  assert.deepEqual([second.prefs.locale, ids(second)], ['zh', ['older', 'newer', 'now']]);
  second.close();

  fs.writeFileSync(`${file}.bak-waiting-3`, disk('en', 'latest')); // and a later one does change it
  assert.equal(new Vault(dir).prefs.locale, 'en');
});

test('a copy set aside does not get the name of one that is settled', (t) => {
  const { dir, file } = folder(t);
  t.mock.method(Atomics, 'wait', () => 'timed-out');
  t.mock.method(Date, 'now', () => 17);
  const earlier = { ...JSON.parse(withSessions('s1')), settledCopies: ['switchboard.json.bak-waiting-17'] };
  fs.writeFileSync(`${file}.bak`, JSON.stringify(earlier)); // the copy waiting-17 itself is gone
  fs.writeFileSync(`${file}.bak-waiting-16`, withSessions('s2'));
  fs.writeFileSync(file, JSON.stringify(earlier));
  new Vault(dir).close();
  const vault = new Vault(dir) as unknown as { moveAside(copy: string, kind: string, stamp: number): string | null };
  fs.writeFileSync(`${file}.bak`, withSessions('s3'));
  assert.equal(vault.moveAside(`${file}.bak`, '.bak-waiting-', 17), `${file}.bak-waiting-18`);
  (vault as unknown as Vault).close();
  assert.ok(ids(new Vault(dir)).includes('s3'));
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
  assert.deepEqual(told, [{ file, why: 'unwritable', keptAs: null, source: null, unread: [], unusable: [], recovered: [], saving: 'failing' }]);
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

test('D4: that saving works again is told, and failures that come and go are told only when they last', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const { dir } = folder(t);
  stored(dir);
  const vault = new Vault(dir);
  const told: string[] = [];
  vault.watchSaving(() => told.push('failing'), () => told.push('working'));
  let broken = false;
  failing(t, 'writeFileSync', 'EACCES', () => broken);
  const change = (fails: boolean, ms: number) => {
    broken = fails;
    vault.patchPrefs({ termFontPx: vault.prefs.termFontPx + 1 });
    t.mock.timers.tick(ms);
    return told.splice(0);
  };
  assert.deepEqual(change(false, 1000), [], 'nothing to take back');
  assert.deepEqual(change(true, 1000), ['failing']);
  assert.deepEqual(change(true, 60_000), []);
  assert.deepEqual(change(false, 16_000), ['working']);
  assert.deepEqual(change(true, 1000), ['failing'], 'a new one is told at once');
  assert.deepEqual(change(false, 16_000), ['working']);
  for (let n = 0; n < 3; n++) {
    assert.deepEqual(change(true, 1000), [], 'now and then');
    assert.deepEqual(change(false, 16_000), ['working']);
  }
  assert.deepEqual([...change(true, 1000), ...change(true, 15_000), ...change(true, 60_000)], ['failing'], 'it lasts');
  assert.deepEqual(change(false, 16_000), ['working']);
  assert.deepEqual(change(false, 60_000), []);
  assert.deepEqual(change(true, 1000), ['failing'], 'long after');
  vault.close();
});

test('D4: a start that could not save and can before anybody listens takes that back', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { dir, file } = folder(t);
  fs.writeFileSync(file, '{bad');
  const full = failing(t, 'writeFileSync', 'ENOSPC', () => true);
  const vault = new Vault(dir);
  assert.equal(vault.trouble?.saving, 'failing');
  full.mock.restore();
  t.mock.timers.tick(15_000);
  const told: string[] = [];
  vault.watchSaving(() => told.push('failing'), () => told.push('working'));
  assert.deepEqual(told, ['working']);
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

for (const content of ['{"schema":2,"sessions":[null,null]}', '{"schema":2,"sessions":[{"title":"a"},"b",{"id":""}]}', '{"schema":2}', '{"schema":2,"sessions":{"s1":{}}}', '{"schema":2,"prefs":{"locale":"zh"},"sessions":null}']) {
  test(`D29: a file without a list of sessions is damaged: ${content}`, (t) => {
    const { dir, file, asideFiles } = folder(t);
    stored(dir);
    new Vault(dir).close();
    const good = fs.readFileSync(`${file}.bak`, 'utf8');
    fs.writeFileSync(file, content);
    const vault = new Vault(dir);
    assert.deepEqual([vault.trouble?.why, vault.trouble?.source, ids(vault)], ['unusable', `${file}.bak`, ['s1']]);
    vault.close();
    assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), good);
    assert.equal(fs.readFileSync(path.join(dir, asideFiles()[0]), 'utf8'), content);
    for (let n = 0; n < 2; n++) {
      const later = new Vault(dir);
      assert.deepEqual([later.trouble, ids(later)], [null, ['s1']]);
      later.close();
    }

    fs.writeFileSync(file, '{bad'); // and now the copy is the one that is like that
    fs.writeFileSync(`${file}.bak`, content);
    const other = new Vault(dir);
    assert.deepEqual([other.trouble?.source, other.trouble?.unusable.length, ids(other)], [null, 1, []]);
    assert.equal(fs.readFileSync(other.trouble!.unusable[0], 'utf8'), content);
    other.close();
  });
}

/** A file with the sessions `ids`, and damaged ones between them. */
const withDamaged = (...ids: string[]) => JSON.stringify({ schema: 2, prefs: { termFontPx: 17 }, sessions: [null, ...ids.flatMap((id) => [{ ...session, id }, { title: `damaged ${id}` }])] });
const damagedCopies = (dir: string, content: string) => fs.readdirSync(dir).filter((name) => fs.readFileSync(path.join(dir, name), 'utf8') === content);

test('D29: of a file with some damaged sessions the others are used, and it is kept', (t) => {
  const { dir, file, asideFiles } = folder(t);
  const content = withDamaged('s1', 's2');
  fs.writeFileSync(file, content);
  fs.writeFileSync(`${file}.bak`, withSessions('s1', 's2', 's3'));
  const vault = new Vault(dir);
  assert.deepEqual([ids(vault), vault.prefs.termFontPx], [['s1', 's2'], 17]);
  const aside = path.join(dir, asideFiles()[0]);
  assert.deepEqual(vault.trouble, { file, why: 'partly', keptAs: aside, source: null, unread: [], unusable: [], recovered: [], saving: 'on' });
  assert.equal(fs.readFileSync(aside, 'utf8'), content);
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), withSessions('s1', 's2', 's3'), 'not replaced by what has less');
  vault.close();
  const next = new Vault(dir);
  assert.deepEqual([next.trouble, ids(next), asideFiles().length], [null, ['s1', 's2'], 1]);
  next.close();
});

test('D29: a file with some damaged sessions that cannot be kept is not overwritten', (t) => {
  const { dir, file } = folder(t);
  const content = withDamaged('s1');
  fs.writeFileSync(file, content);
  const full = failing(t, 'copyFileSync', 'ENOSPC', () => true);
  const vault = new Vault(dir);
  assert.deepEqual([ids(vault), vault.trouble?.why, vault.trouble?.keptAs, vault.trouble?.saving], [['s1'], 'partly', null, 'off']);
  vault.patchPrefs({ termFontPx: 20 });
  vault.close();
  assert.equal(fs.readFileSync(file, 'utf8'), content);
  full.mock.restore();
});

for (const main of ['damaged', 'missing'] as const) {
  test(`D29: of the copy of the last good start the sound sessions are used, and it is kept: state file ${main}`, (t) => {
    const { dir, file } = folder(t);
    const content = withDamaged('s1', 's2');
    if (main === 'damaged') fs.writeFileSync(file, '{bad');
    fs.writeFileSync(`${file}.bak`, content);
    const told = [];
    for (let start = 0; start < 4; start++) {
      const vault = new Vault(dir);
      assert.deepEqual(ids(vault), start < 2 ? ['s1', 's2'] : ['s2']);
      const kept = damagedCopies(dir, content);
      assert.equal(kept.length, 1);
      if (!start) assert.equal(vault.trouble?.source, path.join(dir, kept[0]));
      if (vault.trouble) assert.deepEqual([vault.trouble.partial, vault.trouble.saving], [[path.join(dir, kept[0])], 'on']);
      told.push(!!vault.trouble);
      if (start === 1) vault.dropSession('s1'); // and it does not come back
      if (start === 1) vault.told(); // only now has the page shown it
      vault.close();
    }
    assert.deepEqual(told, [true, true, false, false]);
  });
}

test('D29: a copy with some damaged sessions that cannot be renamed, or is found on a full disk, is not lost', (t) => {
  const { dir, file } = folder(t);
  const content = withDamaged('s1');
  fs.writeFileSync(file, '{bad');
  fs.writeFileSync(`${file}.bak`, content);
  const busy = failing(t, 'renameSync', 'EBUSY', () => true);
  const held = new Vault(dir);
  assert.deepEqual([ids(held), held.trouble?.saving, held.trouble?.partial], [['s1'], 'off', [`${file}.bak`]]);
  held.close();
  busy.mock.restore();
  const full = failing(t, 'writeFileSync', 'ENOSPC', () => true);
  for (let start = 0; start < 2; start++) {
    const vault = new Vault(dir);
    assert.deepEqual([ids(vault), vault.trouble?.saving, vault.trouble?.partial?.length], [['s1'], 'failing', 1]);
    vault.close();
    assert.equal(damagedCopies(dir, content).length, 1);
  }
  full.mock.restore();
  const last = new Vault(dir);
  assert.deepEqual([ids(last), last.trouble?.saving, last.trouble?.source], [['s1'], 'on', last.trouble?.partial?.[0]]);
  last.told();
  last.close();
  const after = new Vault(dir);
  assert.deepEqual([ids(after), after.trouble, damagedCopies(dir, content).length], [['s1'], null, 1]);
  after.close();
});

test('D29: a copy that can be read again and has some damaged sessions is added and kept', (t) => {
  const { dir, file } = folder(t);
  const content = withDamaged('s1');
  fs.writeFileSync(file, withSessions('new'));
  fs.writeFileSync(`${file}.bak-waiting-1`, content);
  const vault = new Vault(dir);
  assert.deepEqual([ids(vault), vault.trouble?.recovered, vault.trouble?.partial], [['s1', 'new'], [], [`${file}.bak-unusable-1`]]);
  vault.told();
  vault.close();
  assert.equal(fs.readFileSync(`${file}.bak-unusable-1`, 'utf8'), content);
  assert.equal(new Vault(dir).trouble, null);
});

test('D29: an empty list of sessions is a sound one', (t) => {
  const { dir, file } = folder(t);
  fs.writeFileSync(file, '{"schema":2,"sessions":[]}');
  fs.writeFileSync(`${file}.bak`, withSessions('s1'));
  const vault = new Vault(dir);
  assert.deepEqual([vault.trouble, ids(vault)], [null, []]);
  vault.close();
});

test('D28: sessions that were added from a copy are in the copy of the last good start at once', (t) => {
  const { dir, file } = folder(t);
  fs.writeFileSync(file, withSessions('new'));
  fs.writeFileSync(`${file}.bak-waiting-1`, withSessions('s1', 's2'));
  const vault = new Vault(dir);
  assert.deepEqual(ids(vault), ['s1', 's2', 'new']);
  vault.close();
  fs.writeFileSync(file, '{bad');
  fs.rmSync(`${file}.bak-restored-1`); // as the notice allows
  const next = new Vault(dir);
  assert.deepEqual([next.trouble?.source, ids(next)], [`${file}.bak`, ['s1', 's2', 'new']]);
  next.close();
});

for (const step of ['copyFileSync', 'renameSync'] as const) {
  test(`D28: the earlier copy stays when it cannot be replaced (${step}), and is replaced with the next change`, (t) => {
    const { dir, file } = folder(t);
    const backup = `${file}.bak`;
    fs.writeFileSync(file, '{bad');
    fs.writeFileSync(backup, withSessions('new'));
    fs.writeFileSync(`${file}.bak-waiting-1`, withSessions('s1'));
    const broken = failing(t, step, 'ENOSPC', (args) => args.includes(`${backup}.part`));
    const vault = new Vault(dir);
    assert.deepEqual([ids(vault), vault.trouble?.saving], [['s1', 'new'], 'on'], 'the state itself is saved');
    assert.equal(fs.readFileSync(backup, 'utf8'), withSessions('new'));
    assert.ok(fs.existsSync(`${file}.bak-restored-1`));
    broken.mock.restore();
    vault.patchPrefs({ termFontPx: 20 });
    vault.writeNow();
    assert.deepEqual(JSON.parse(fs.readFileSync(backup, 'utf8')).sessions.map((s: SavedSession) => s.id), ['s1', 'new']);
    const once = fs.readFileSync(backup, 'utf8');
    vault.patchPrefs({ termFontPx: 21 });
    vault.close();
    assert.equal(fs.readFileSync(backup, 'utf8'), once, 'otherwise it is from the start');
  });
}

test('D28: when the added sessions could be saved only later, the copy follows then', (t) => {
  const { dir, file } = folder(t);
  fs.writeFileSync(file, withSessions('new'));
  fs.writeFileSync(`${file}.bak-waiting-1`, withSessions('s1'));
  const full = failing(t, 'writeFileSync', 'ENOSPC', () => true);
  const vault = new Vault(dir);
  assert.equal(vault.trouble?.saving, 'failing');
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), withSessions('new'));
  full.mock.restore();
  vault.writeNow();
  assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')).sessions.map((s: SavedSession) => s.id), ['s1', 'new']);
  vault.close();
});

test('D27: changes to a stock agent and to the grid, before and after an unreadable copy, are brought together one by one', (t) => {
  const { dir, file } = folder(t);
  const usual = agentSpec(DEFAULT_PREFS, 'claude')!;
  const change = (own: Partial<AgentSpec>, prefs = DEFAULT_PREFS) => storeAgent(prefs, { ...usual, ...own }).stockTweaks!; // as the Agents dialog saves it: with all fields
  const disk = (prefs: Partial<Prefs>) => JSON.stringify({ schema: 2, prefs, sessions: [] });
  fs.writeFileSync(file, disk({ stockTweaks: change({ baseArgs: '--new', settleMs: 900 }), matrix: { cols: 3, rows: 2 } }));
  fs.writeFileSync(`${file}.bak-waiting-1`, disk({ stockTweaks: { ...change({ exe: '/opt/claude', baseArgs: '--old' }), codex: { exe: '/opt/codex' } }, matrix: { cols: 4, rows: 5 } }));
  const { prefs } = new Vault(dir);
  const { exe, baseArgs, settleMs, promptPattern } = agentSpec(prefs, 'claude')!;
  assert.deepEqual([exe, baseArgs, settleMs, promptPattern], ['/opt/claude', '--new', 900, usual.promptPattern]);
  assert.equal(agentSpec(prefs, 'codex')!.exe, '/opt/codex');
  assert.deepEqual(prefs.matrix, { cols: 3, rows: 5 });
});

test('a start tells that it cannot save for as long as sessions of a copy are not saved', (t) => {
  const { dir, file } = folder(t);
  fs.writeFileSync(file, withSessions('new'));
  fs.writeFileSync(`${file}.bak-waiting-1`, withSessions('s1'));
  const full = failing(t, 'writeFileSync', 'ENOSPC', () => true);
  for (let n = 0; n < 2; n++) {
    const vault = new Vault(dir);
    assert.deepEqual([vault.trouble?.saving, ids(vault)], ['failing', ['s1', 'new']]);
    vault.close();
    assert.ok(fs.existsSync(`${file}.bak-waiting-1`));
  }
  const last = new Vault(dir);
  full.mock.restore();
  last.close(); // saved while quitting
  for (const copy of fs.readdirSync(dir).filter((name) => name.includes('-waiting-'))) fs.rmSync(path.join(dir, copy)); // or it has another name by now
  const after = new Vault(dir);
  assert.deepEqual([after.trouble, ids(after)], [null, ['s1', 'new']]);
  after.close();
});
