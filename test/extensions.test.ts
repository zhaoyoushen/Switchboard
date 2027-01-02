import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type * as Mirror from '../src/backend/extensions/mirror';
import type * as Cli from '../src/backend/extensions/cli';
import { forgetLocations } from '../src/backend/agents/which';
import { withEnv } from './platform';

// These modules settle on the home folder when they are loaded: give them one of our own first.
const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'swb-home-')));
Object.assign(process.env, { HOME: home, USERPROFILE: home });
const { mirrorToCodex }: typeof Mirror = require('../src/backend/extensions/mirror');
const { runCli }: typeof Cli = require('../src/backend/extensions/cli');
after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const shared = path.join(home, '.agents', 'skills');
const read = (...segments: string[]) => fs.readFileSync(path.join(...segments), 'utf8');

function skill(folder: string, text = 'body', meta = '') {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: x\n${meta}---\n${text}`);
  return path.join(folder, 'SKILL.md');
}

test('a skill is copied to Codex, and copied again over the old copy', () => {
  const folder = path.join(home, '.claude', 'skills', 'one');
  assert.deepEqual(mirrorToCodex(skill(folder, 'v1', 'disable-model-invocation: true\n')), { ok: true, text: path.join(shared, 'one') });
  assert.match(read(shared, 'one', 'agents', 'openai.yaml'), /allow_implicit_invocation: false/);
  fs.writeFileSync(path.join(shared, 'one', 'stale.txt'), '');
  assert.ok(mirrorToCodex(skill(folder, 'v2')).ok);
  assert.match(read(shared, 'one', 'SKILL.md'), /v2/);
  assert.deepEqual(fs.readdirSync(path.join(shared, 'one')), ['SKILL.md']);
  assert.deepEqual(fs.readdirSync(shared), ['one']); // nothing temporary stays behind
});

test('a copy that fails half way leaves the earlier one as it was', (t) => {
  const doc = skill(path.join(home, '.claude', 'skills', 'two'), 'new');
  skill(path.join(shared, 'two'), 'earlier');
  t.mock.method(fs, 'copyFileSync', () => {
    throw new Error('disk full');
  });
  assert.deepEqual(mirrorToCodex(doc), { ok: false, text: 'disk full' });
  assert.match(read(shared, 'two', 'SKILL.md'), /earlier/);
  assert.ok(!fs.readdirSync(shared).some((name) => name.startsWith('.')));
});

test('a skill that already lives in the shared folder, behind a link, is not deleted', () => {
  skill(path.join(shared, 'three'), 'original');
  const linked = path.join(home, 'linked-skills');
  fs.symlinkSync(shared, linked, 'junction');
  const outcome = mirrorToCodex(path.join(linked, 'three', 'SKILL.md'));
  assert.equal(outcome.ok, false);
  assert.match(read(shared, 'three', 'SKILL.md'), /original/);
});

test('a CLI that hangs is ended, with what it started, and answered for', async (t) => {
  const bin = path.join(home, 'bin');
  const note = path.join(home, 'pid');
  fs.mkdirSync(bin);
  // The program starts another one that keeps the output pipe open, as git does.
  const script = path.join(bin, 'hang.js');
  fs.writeFileSync(
    script,
    `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(Object,1000)'], { stdio: 'inherit' });
     require('fs').writeFileSync(${JSON.stringify(note)}, String(c.pid)); console.log('begun'); setInterval(Object, 1000);`,
  );
  if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "${script}"\r\n`);
  else fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\n"${process.execPath}" "${script}"\n`, { mode: 0o755 });
  withEnv(t, { PATH: bin + path.delimiter + process.env.PATH });
  forgetLocations();

  const run = await runCli('claude', [], { timeoutMs: 2500 });
  assert.equal(run.code, -1);
  assert.match(run.out, /begun/);
  assert.match(run.err, /\[timeout\]/);
  const grandchild = Number(fs.readFileSync(note, 'utf8'));
  const alive = () => {
    try {
      return process.kill(grandchild, 0);
    } catch {
      return false;
    }
  };
  for (let n = 0; n < 50 && alive(); n++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(alive(), false);
});

test('links in a skill stay links, also those that lead nowhere; nothing from outside is copied', () => {
  const outside = path.join(home, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'private.txt'), 'private');
  const real = path.join(home, 'repo', 'linked');
  const doc = skill(path.join(real), 'text', 'disable-model-invocation: true\n');
  fs.mkdirSync(path.join(real, 'sub'));
  const links: [name: string, leadsTo: string, goal: string][] = [
    ['gone', path.join(home, 'nowhere'), path.join(home, 'nowhere')],
    ['folder', outside, outside],
    ['agents', path.join(home, 'nowhere', 'agents'), path.join(home, 'nowhere', 'agents')],
  ];
  // relative links, links to files and links to themselves cannot be made everywhere on Windows
  if (process.platform !== 'win32') {
    links.push([path.join('sub', 'gone'), '../../missing', path.join(home, 'repo', 'missing')]);
    links.push([path.join('sub', 'file'), '../../../outside/private.txt', path.join(outside, 'private.txt')]);
    links.push(['loop', 'loop', path.join(real, 'loop')]);
  }
  for (const [name, leadsTo] of links) fs.symlinkSync(leadsTo, path.join(real, name), 'junction');
  const entry = path.join(home, '.claude', 'skills', 'linked'); // as people keep skills in a repository
  fs.symlinkSync(real, entry, 'junction');

  for (let n = 0; n < 2; n++) assert.deepEqual(mirrorToCodex(path.join(entry, 'SKILL.md')), { ok: true, text: path.join(shared, 'linked') });
  const plain = (place: string) => path.resolve(place.replace(/^\\\\\?\\/, '')).toLowerCase();
  const base = (place: string) => plain(path.join(fs.realpathSync.native(home), path.relative(home, place)));
  for (const [name, , goal] of links) {
    const copy = path.join(shared, 'linked', name);
    assert.ok(fs.lstatSync(copy).isSymbolicLink(), name);
    assert.ok([plain(goal), base(goal)].includes(plain(fs.readlinkSync(copy))), `${name}: ${fs.readlinkSync(copy)}`);
  }
  assert.equal(read(shared, 'linked', 'SKILL.md'), fs.readFileSync(doc, 'utf8'));
  assert.deepEqual(fs.readdirSync(outside), ['private.txt']);
  assert.ok(!fs.existsSync(path.join(home, 'nowhere')), 'nothing is written through a link');
});

test('D10: a skill in a folder with any name is copied', (t) => {
  t.mock.method(fs, 'cpSync', () => assert.fail('ends the process on Windows for such names'));
  const elsewhere = path.join(home, '别处');
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, '说明.txt'), 'linked');
  for (const name of ['中文 技能', 'with space', "it's (new) & 100%"]) {
    const folder = path.join(home, '.claude', 'skills', name);
    const doc = skill(folder, name);
    fs.mkdirSync(path.join(folder, '脚本', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(folder, '脚本', 'deep', '运行.sh'), name);
    fs.symlinkSync(elsewhere, path.join(folder, 'link'), 'junction');
    for (let n = 0; n < 2; n++) assert.deepEqual(mirrorToCodex(doc), { ok: true, text: path.join(shared, name) });
    assert.ok(read(shared, name, 'SKILL.md').includes(name));
    assert.equal(read(shared, name, '脚本', 'deep', '运行.sh'), name);
    assert.equal(read(shared, name, 'link', '说明.txt'), 'linked');
  }
  const inside = path.join(home, '.claude', 'skills', 'one', 'sub', '..', 'SKILL.md'); // never a name like ".."
  assert.equal(mirrorToCodex(inside).text, path.join(shared, 'one'));
  assert.deepEqual(mirrorToCodex(skill(path.join(home, '.agents'))), { ok: false, text: `${shared} is inside ${path.join(home, '.agents')}` }); // not into itself
  assert.ok(!fs.readdirSync(shared).some((name) => name.startsWith('.')));
});
