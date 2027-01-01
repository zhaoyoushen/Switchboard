import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { expandHome } from '../src/backend/agents/which';
import { launch } from '../src/backend/ipc';
import { translate } from '../src/common/locale';
import { CUSTOM_AGENT_TEMPLATE, DEFAULT_PREFS } from '../src/common/model';
import { pretend, standInProgram, withEnv } from './platform';

/** Starts sessions in the folders given; `opened` lists the ones that were accepted. */
function starter(t: TestContext) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'swb-folder-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  withEnv(t, { HOME: base, USERPROFILE: base });
  const opened: string[] = [];
  const prefs = { ...DEFAULT_PREFS, userAgents: [{ ...CUSTOM_AGENT_TEMPLATE, id: 'x', label: 'x', exe: standInProgram(t) }] };
  const ctx: any = {
    vault: { prefs, patchPrefs() {} },
    hub: { size: 0, open: (_agent: string, _title: string, dir: string) => opened.push(dir) },
    locale: () => 'en',
    say: (key: Parameters<typeof translate>[1], vars?: Parameters<typeof translate>[2]) => translate('en', key, vars),
  };
  const start = async (dir: string) => {
    const result = await launch(ctx, { agent: 'x', title: '', dir, worktree: false, extraArgs: '' });
    return result.ok ? 'ok' : result.reason;
  };
  return { base, opened, start };
}

test('D7: a working directory that is a file, or is not there, is refused with the reason', async (t) => {
  const { base, opened, start } = starter(t);
  const file = path.join(base, 'file.txt');
  fs.writeFileSync(file, '');
  assert.equal(await start(file), `Not a directory: ${file}`);
  assert.match(await start(path.join(base, 'gone')), /^Directory does not exist/);
  assert.match(await start('  '), /^Directory does not exist/);
  assert.deepEqual(opened, []);
  assert.equal(await start(base), 'ok');
});

test('D7: so is one that may not be entered', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'about Unix permissions' : false }, async (t) => {
  const { base, opened, start } = starter(t);
  const closed = path.join(base, 'closed');
  fs.mkdirSync(closed, { mode: 0o600 });
  assert.equal(await start(closed), `No permission to open the directory: ${closed}`);
  assert.equal(await start(path.join(closed, 'inside')), `No permission to open the directory: ${path.join(closed, 'inside')}`);
  assert.deepEqual(opened, []);
});

test('D8: ~ stands for the home folder in a working directory', async (t) => {
  const { base, opened, start } = starter(t);
  fs.mkdirSync(path.join(base, 'work'));
  for (const typed of ['~', '~/', '~/work']) assert.equal(await start(typed), 'ok', typed);
  assert.deepEqual(opened, [base, base, path.join(base, 'work')]);
});

test('D8: ~ is read by the rules of each platform', (t) => {
  t.mock.method(os, 'homedir', () => 'C:\\Users\\me');
  pretend(t, 'win32');
  assert.equal(expandHome('~\\work'), 'C:\\Users\\me\\work');
  assert.equal(expandHome('~/work'), 'C:\\Users\\me\\work');
  assert.equal(expandHome('~user'), '~user');
  pretend(t, 'linux');
  assert.equal(expandHome('~\\work'), '~\\work');
});
