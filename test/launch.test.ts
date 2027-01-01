import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leaveAppImage } from '../src/backend/appImage';
import { pathId } from '../src/backend/extensions/places';
import { childEnvironment, commandLine } from '../src/backend/terminal/launch';
import { onWindows, pathForRtl, ptyOptions } from '../src/ui/platform';
import { pretend, withEnv } from './platform';

test('windows: batch shims go through cmd.exe as one verbatim string', (t) => {
  pretend(t, 'win32');
  withEnv(t, { ComSpec: 'C:\\Windows\\system32\\cmd.exe' });
  assert.deepEqual(commandLine('C:\\my npm\\codex.cmd', ['-c', 'a b']), {
    file: 'C:\\Windows\\system32\\cmd.exe',
    args: '/d /s /c ""C:\\my npm\\codex.cmd" -c "a b""',
  });
  assert.deepEqual(commandLine('C:\\x\\claude.exe', ['a b']), { file: 'C:\\x\\claude.exe', args: ['a b'] });
});

test('linux: every program is started directly', (t) => {
  pretend(t, 'linux');
  assert.deepEqual(commandLine('/opt/run.cmd', ['a b', '$HOME']), { file: '/opt/run.cmd', args: ['a b', '$HOME'] });
});

test('paths are compared case-insensitively on windows only', (t) => {
  pretend(t, 'win32');
  assert.equal(pathId('/Repo/App/'), pathId('/repo/app'));
  pretend(t, 'linux');
  assert.notEqual(pathId('/Repo/App'), pathId('/repo/app'));
  assert.equal(pathId('/Repo/App/'), '/Repo/App');
  assert.equal(pathId('/'), '/');
});

test('children do not inherit the outer Claude session', (t) => {
  withEnv(t, { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', SWB_KEEP: 'yes' });
  const env = childEnvironment('abc');
  assert.equal(env.CLAUDECODE, undefined);
  assert.equal(env.CLAUDE_CODE_SESSION_ID, undefined);
  assert.equal(env.SWB_KEEP, 'yes');
  assert.equal(env.SWB_SESSION_ID, 'abc');
});

test('the AppImage mount is removed from the environment', () => {
  const env: NodeJS.ProcessEnv = {
    APPIMAGE: '/home/u/Switchboard.AppImage',
    APPDIR: '/tmp/.mount_Sw',
    ARGV0: './Switchboard.AppImage',
    OWD: '/home/u',
    PATH: '/tmp/.mount_Sw:/tmp/.mount_Sw/usr/sbin:/usr/bin:/tmp/.mount_Swim/bin',
    LD_LIBRARY_PATH: '/tmp/.mount_Sw/usr/lib',
    XDG_DATA_DIRS: '/tmp/.mount_Sw/usr/share/:/usr/share/',
    HOME: '/home/u',
  };
  leaveAppImage(env);
  assert.deepEqual(env, { PATH: '/usr/bin:/tmp/.mount_Swim/bin', XDG_DATA_DIRS: '/usr/share/', HOME: '/home/u' });
});

test('outside an AppImage the environment stays as it is', () => {
  const env: NodeJS.ProcessEnv = { Path: 'C:\\Windows;C:\\x', APPDIR: 'C:\\app' };
  leaveAppImage(env);
  assert.deepEqual(env, { Path: 'C:\\Windows;C:\\x', APPDIR: 'C:\\app' });
});

test('xterm is told about ConPTY on windows only', () => {
  const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45';
  const linux = 'Mozilla/5.0 (X11; Linux x86_64) Electron/45';
  assert.equal(onWindows(windows), true);
  assert.deepEqual(ptyOptions(windows), { windowsPty: { backend: 'conpty' } });
  assert.deepEqual(ptyOptions(linux), {});
});

test('only unix paths get direction marks on the card', () => {
  assert.equal(pathForRtl('/home/u/app'), '\u200e/home/u/app\u200e');
  assert.equal(pathForRtl('C:\\repo'), 'C:\\repo');
});

test('agents do not pass for Switchboard on the desktop', (t) => {
  withEnv(t, { CHROME_DESKTOP: 'switchboard.desktop' }); // what Electron sets
  assert.equal('CHROME_DESKTOP' in childEnvironment('abc'), false);
  withEnv(t, { CHROME_DESKTOP: 'other.desktop' });
  assert.equal(childEnvironment('abc').CHROME_DESKTOP, 'other.desktop');
});
