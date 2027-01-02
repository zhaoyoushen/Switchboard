import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { test, type TestContext } from 'node:test';
import { forgetLocations, locate, needsCmdShell } from '../src/backend/agents/which';
import { pretend, withEnv } from './platform';

/** A file system holding only `files`; the value says whether the file is executable. */
function disk(t: TestContext, files: Record<string, boolean>) {
  const missing = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  t.mock.method(fs, 'statSync', (file: string) => {
    if (!(file in files)) throw missing();
    return { isFile: () => true };
  });
  t.mock.method(fs, 'lstatSync', () => {
    throw missing();
  });
  t.mock.method(fs, 'accessSync', (file: string) => {
    if (!files[file]) throw new Error('EACCES');
  });
  forgetLocations();
}

test('linux: the first executable in PATH wins, files without the x bit are skipped', (t) => {
  pretend(t, 'linux');
  withEnv(t, { PATH: '/a:/b:/c', PATHEXT: undefined });
  disk(t, { '/a/claude': false, '/b/claude': true, '/c/claude': true, '/a/claude.exe': true });
  assert.equal(locate('claude'), '/b/claude');
  assert.equal(locate('codex'), '');
});

test('linux: absolute paths must be executable', (t) => {
  pretend(t, 'linux');
  disk(t, { '/opt/tool': true, '/opt/notes.txt': false });
  assert.equal(locate('/opt/tool'), '/opt/tool');
  assert.equal(locate('/opt/notes.txt'), '');
});

test('linux: names with a dot and .cmd files get no special treatment', (t) => {
  pretend(t, 'linux');
  withEnv(t, { PATH: '/a' });
  disk(t, { '/a/run.cmd': true, '/a/python3.14': true });
  assert.equal(locate('python3.14'), '/a/python3.14');
  assert.equal(locate('run.cmd'), '/a/run.cmd');
  assert.equal(needsCmdShell('/a/run.cmd'), false);
});

test('windows: .exe beats an earlier .cmd shim', (t) => {
  pretend(t, 'win32');
  withEnv(t, { PATH: 'C:\\npm;"C:\\Program Files\\Claude"', PATHEXT: '.COM;.EXE;.BAT;.CMD' });
  disk(t, { 'C:\\npm\\claude.cmd': false, 'C:\\Program Files\\Claude\\claude.exe': false, 'C:\\npm\\codex.cmd': false });
  assert.equal(locate('claude'), 'C:\\Program Files\\Claude\\claude.exe');
  assert.equal(locate('codex'), 'C:\\npm\\codex.cmd');
  assert.equal(locate('C:\\npm\\codex.cmd'), 'C:\\npm\\codex.cmd');
  assert.equal(needsCmdShell('C:\\npm\\codex.CMD'), true);
  assert.equal(needsCmdShell('C:\\x\\claude.exe'), false);
});

test('windows: an app execution alias that cannot be stat\'ed still counts', (t) => {
  pretend(t, 'win32');
  withEnv(t, { PATH: 'C:\\WindowsApps', PATHEXT: '.EXE' });
  disk(t, {});
  t.mock.method(fs, 'lstatSync', () => ({ isDirectory: () => false }));
  assert.equal(locate('codex'), 'C:\\WindowsApps\\codex.exe');
});

test('a path from ~/ is looked for in the home folder', (t) => {
  const home = t.mock.method(os, 'homedir', () => '/home/u');
  pretend(t, 'linux');
  withEnv(t, { PATH: '/a' });
  disk(t, { '/home/u/bin/tool': true, '/a/~tool': true });
  assert.equal(locate('~/bin/tool'), '/home/u/bin/tool');
  assert.equal(locate('~/bin/absent'), '');
  assert.equal(locate('~tool'), '/a/~tool'); // only ~/ stands for the home folder
  pretend(t, 'win32');
  home.mock.mockImplementation(() => 'C:\\Users\\u');
  disk(t, { 'C:\\Users\\u\\bin\\tool.exe': false });
  assert.equal(locate('~\\bin\\tool.exe'), 'C:\\Users\\u\\bin\\tool.exe');
  assert.equal(locate('~/bin/tool.exe'), 'C:\\Users\\u\\bin\\tool.exe');
});
