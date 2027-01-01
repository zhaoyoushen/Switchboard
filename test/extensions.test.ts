import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type * as Mirror from '../src/backend/extensions/mirror';

// These modules settle on the home folder when they are loaded: give them one of our own first.
const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'swb-home-')));
Object.assign(process.env, { HOME: home, USERPROFILE: home });
const { mirrorToCodex }: typeof Mirror = require('../src/backend/extensions/mirror');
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
  t.mock.method(fs, 'cpSync', (_from: string, to: string) => {
    fs.mkdirSync(to);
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
