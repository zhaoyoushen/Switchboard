import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { HookReceiver } from '../src/backend/hooks/receiver';
import { branchNameFor, worktreeFor } from '../src/backend/gitWorktree';
import { launch } from '../src/backend/ipc';
import { Vault } from '../src/backend/state';
import { SessionHub } from '../src/backend/terminal/hub';
import { translate } from '../src/common/locale';
import { CUSTOM_AGENT_TEMPLATE, type SessionView } from '../src/common/model';

function repository(t: TestContext) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'swb-git-')));
  const teardown: (() => Promise<void>)[] = []; // sessions must end before their folders can go (Windows)
  t.after(async () => {
    for (const step of teardown) await step();
    // Not rmSync: its retries would hold up node-pty, which needs the event loop to end a process there.
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const repo = path.join(base, 'app');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
  fs.mkdirSync(repo);
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  return { base, repo, git, teardown };
}

/** A link to a folder; on Windows one that needs no special rights. */
const link = (target: string, at: string) => fs.symlinkSync(target, at, 'junction');

/** Everything launching a session touches, with real files and a plain node process as the agent. */
function bench({ base, teardown }: ReturnType<typeof repository>) {
  const vault = new Vault(path.join(base, 'data'));
  const spec = { ...CUSTOM_AGENT_TEMPLATE, id: 'x', label: 'x', exe: process.execPath, baseArgs: '-e "setInterval(Object,1000)"' };
  vault.patchPrefs({ userAgents: [spec] });
  const say = (key: Parameters<typeof translate>[1], vars?: Parameters<typeof translate>[2]) => translate('zh', key, vars);
  const hub = new SessionHub(
    { vault, hooks: new HookReceiver(path.join(base, 'hooks'), () => {}), locale: () => 'zh', say, specFor: () => spec },
    { output() {}, changed() {}, phaseMoved() {}, gone() {} },
  );
  teardown.push(async () => {
    await hub.closeAll();
    vault.close();
  });
  const start = (dir: string, title: string) =>
    launch({ vault, hub, locale: () => 'zh', say }, { agent: 'x', title, dir, worktree: true, extraArgs: '' });
  return { vault, hub, start };
}

test('branch names keep letters of any script', () => {
  assert.equal(branchNameFor('修复登录'), '修复登录');
  assert.equal(branchNameFor(' PROJ-101  修复登录 '), 'PROJ-101-修复登录');
  assert.equal(branchNameFor('PROJ-101'), 'PROJ-101');
  assert.equal(branchNameFor('v1.2_rc'), 'v1.2_rc');
  assert.equal(branchNameFor('x'.repeat(60)), 'x'.repeat(60));
  assert.doesNotThrow(() => encodeURIComponent(branchNameFor('a' + '𠮷'.repeat(40)))); // no half characters
});

test('a name that lost something is marked, always in the same way', () => {
  const marked = (title: string, name: string) => {
    assert.match(branchNameFor(title), new RegExp(`^${name}-[0-9a-f]{8}$`));
    assert.equal(branchNameFor(` ${title} `), branchNameFor(title));
    assert.ok(branchNameFor(title).length <= 60);
  };
  marked('🙂', 'session');
  marked('fix: the thing', 'fix-the-thing');
  marked('PROJ-101 修复 / 登录！', 'PROJ-101-修复-登录');
  marked('.a..b.lock', 'a.b');
  marked('很'.repeat(80), '很{51}');
  const alike = ['🙂', '🔥', '！！', '', 'session', 'fix the thing', 'fix: the thing', 'fix the thing!', `${'长'.repeat(60)}一`, `${'长'.repeat(60)}二`];
  assert.equal(new Set(alike.map(branchNameFor)).size, alike.length);
  assert.equal(branchNameFor('🙂'), 'session-' + crypto.createHash('sha256').update('🙂').digest('hex').slice(0, 8)); // must never change
});

test('titles that differ in signs, in the end or in case only get folders of their own, and keep them', async (t) => {
  const { repo } = repository(t);
  const titles = ['🙂', '🔥', `${'x'.repeat(60)}1`, `${'x'.repeat(60)}2`, 'Case', 'case'];
  const folders: string[] = [];
  for (const title of titles) folders.push(await worktreeFor(repo, title));
  assert.equal(new Set(folders.map((folder) => fs.realpathSync.native(folder))).size, titles.length);
  for (const [n, title] of titles.entries()) assert.equal(await worktreeFor(repo, title), folders[n]);
});

test('two sessions with different Chinese titles get different worktrees', async (t) => {
  const place = repository(t);
  const { base, repo, git } = place;
  const { hub, start } = bench(place);
  const results = [await start(repo, '修复登录'), await start(repo, '重构支付')];
  assert.deepEqual(results.map((r) => r.ok), [true, true]);
  const dirs = hub.views().map((view) => view.dir);
  assert.deepEqual(dirs, [path.join(base, 'app-修复登录'), path.join(base, 'app-重构支付')]);
  for (const dir of dirs) assert.ok(fs.existsSync(path.join(dir, '.git')));
  assert.equal(git('-c', 'core.quotePath=false', 'branch', '--list', '修复登录').includes('修复登录'), true);
});

test('a worktree made earlier is used again, also from inside another one', async (t) => {
  const { repo, git } = repository(t);
  const first = await worktreeFor(repo, 'ticket');
  assert.equal(await worktreeFor(repo, 'ticket'), first);
  git('worktree', 'add', '-q', '-b', 'inner', `${first}-more`);
  assert.equal(await worktreeFor(first, 'more'), `${first}-more`);
});

test('a folder that is not ours is refused and left untouched', async (t) => {
  const place = repository(t);
  const { base, repo, git } = place;
  const { vault, hub, start } = bench(place);
  const before = vault.prefs;
  const other = path.join(base, 'app-other'); // another project that happens to have this name
  fs.mkdirSync(other);
  execFileSync('git', ['-C', other, 'init', '-q']);
  const plain = path.join(base, 'app-plain');
  fs.mkdirSync(plain);
  fs.writeFileSync(path.join(base, 'app-file'), 'text');
  const tree = () => fs.readdirSync(base, { recursive: true }).filter((name) => !String(name).startsWith('data')).sort();
  const files = tree();

  for (const title of ['other', 'plain', 'file']) {
    const result = await start(repo, title);
    assert.ok(!result.ok);
    assert.match(result.reason, /已经存在/);
    assert.ok(result.reason.includes(`app-${title}`));
  }
  assert.match(translate('en', 'fault.worktreeTaken', { dir: 'D' }), /^D already exists/);
  assert.deepEqual(tree(), files);
  assert.equal(git('branch', '--list', 'other', 'plain', 'file'), '');
  assert.equal(hub.size, 0);
  assert.equal(vault.prefs, before);
});

test('D25: a link to nowhere is refused like any other name that is taken, and leaves no branch behind', async (t) => {
  const place = repository(t);
  const { base, repo, git } = place;
  const { hub, start } = bench(place);
  link(path.join(base, 'nowhere'), path.join(base, 'app-t7'));
  const files = fs.readdirSync(base).sort();
  const result = await start(repo, 't7');
  assert.ok(!result.ok && /已经存在/.test(result.reason) && result.reason.includes('app-t7'));
  assert.deepEqual(fs.readdirSync(base).sort(), files);
  assert.equal(git('branch', '--list', 't7'), '');
  assert.equal(hub.size, 0);
});

test('D26: no session starts in the main working folder, or in the worktree of another session, by way of a link', async (t) => {
  const place = repository(t);
  const { base, repo, git } = place;
  const { hub, start } = bench(place);
  fs.mkdirSync(path.join(repo, 'sub'));
  const other = await worktreeFor(repo, 'other');
  fs.mkdirSync(path.join(other, 'inner'));
  const places = { main: repo, sub: path.join(repo, 'sub'), git: path.join(repo, '.git'), theirs: other, inner: path.join(other, 'inner') };
  for (const [title, target] of Object.entries(places)) link(target, path.join(base, `app-${title}`));
  link(path.join(base, 'app-main'), path.join(base, 'app-twice'));
  for (const title of [...Object.keys(places), 'twice']) {
    const result = await start(repo, title);
    assert.ok(!result.ok && /已经存在/.test(result.reason) && result.reason.includes(`app-${title}`), title);
    assert.equal(git('branch', '--list', title), '', title);
  }
  assert.equal(hub.size, 0);
});

test('D26: the main working folder is refused under its own name too', async (t) => {
  const { base, repo } = repository(t);
  const short = path.join(base, 'ap'); // a worktree whose name is the start of the name of the main folder
  fs.renameSync(repo, path.join(base, 'ap-main'));
  execFileSync('git', ['-C', path.join(base, 'ap-main'), 'worktree', 'add', '-q', '-b', 'side', short]);
  await assert.rejects(worktreeFor(short, 'main'), { code: 'folder-taken' });
});

test('D26: a worktree of this repository that was moved, with a link in its place, is still used', async (t) => {
  const { base, repo, git } = repository(t);
  const folder = await worktreeFor(repo, 'moved');
  const elsewhere = path.join(base, 'elsewhere');
  git('worktree', 'move', folder, elsewhere);
  link(elsewhere, folder);
  assert.equal(await worktreeFor(repo, 'moved'), folder);
});

test('outside a repository there is a plain refusal', async (t) => {
  const place = repository(t);
  const { base } = place;
  const { start } = bench(place);
  const result = await start(base, 'x');
  assert.ok(!result.ok && /不是 git 仓库/.test(result.reason));
});

test('a session saved with a worktree named the old way opens there again', async (t) => {
  const place = repository(t);
  const { base, repo, git } = place;
  const dir = `${repo}-session`; // what "修复登录" used to become
  git('worktree', 'add', '-q', '-b', 'session', dir);
  const { vault, hub } = bench(place);
  vault.putSession({ id: 'old', agent: 'x', title: '修复登录', dir, resumeToken: '', memo: {}, born: 1, extraArgs: '' });
  hub.reopenSaved();
  const [view] = hub.views() as SessionView[];
  assert.equal(view.dir, dir);
  assert.equal(view.phase, 'idle'); // running: a start that failed would be 'ended'
});

test('a worktree that is ready only when the app is quitting starts no agent', async (t) => {
  const place = repository(t);
  const { vault, hub, start } = bench(place);
  const starting = start(place.repo, 'late');
  await hub.closeAll();
  const result = await starting;
  assert.equal(result.ok, false);
  assert.equal(hub.size, 0);
  assert.deepEqual(vault.sessions, []);
});

test('a repository reached by a path in another case leads to the same worktree', async (t) => {
  const { repo, base } = repository(t);
  const folder = await worktreeFor(repo, 'fix');
  // As on a file system that ignores case: what is there is spelled App-fix, and was asked for as app-fix.
  const { native } = fs.realpathSync;
  t.mock.method(fs.realpathSync, 'native', (target: string) => (target === folder ? path.join(base, 'App-fix') : native(target)));
  const { existsSync } = fs;
  const asked: string[] = [];
  t.mock.method(fs, 'existsSync', (target: string) => (asked.push(target), existsSync(target)));
  await worktreeFor(repo, 'fix').catch(() => {});
  assert.ok(asked.length > 0 && asked.every((target) => path.basename(target) === 'app-fix'), asked.join());
});
