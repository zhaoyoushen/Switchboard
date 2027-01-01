import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type * as Extensions from '../src/backend/extensions';

// The locations are settled when the module is loaded, hence a file (and process) of its own.
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'swb-places-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));
Object.assign(process.env, {
  HOME: path.join(base, 'home'),
  USERPROFILE: path.join(base, 'home'),
  CLAUDE_CONFIG_DIR: path.join(base, 'claude'),
  CODEX_HOME: path.join(base, 'codex'),
});
const { takeInventory }: typeof Extensions = require('../src/backend/extensions');

test('skills are looked for where CLAUDE_CONFIG_DIR and CODEX_HOME point', () => {
  for (const folder of ['claude/skills/mine', 'codex/skills/theirs', 'home/.claude/skills/unused', 'home/.codex/skills/unused']) {
    fs.mkdirSync(path.join(base, folder), { recursive: true });
    fs.writeFileSync(path.join(base, folder, 'SKILL.md'), '---\ndescription: d\n---\n');
  }
  const found = takeInventory([]).skills.map((skill) => `${skill.origin}:${skill.name}`);
  assert.deepEqual(found.sort(), ['codex:theirs', 'personal:mine']);
});
