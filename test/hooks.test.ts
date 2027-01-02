import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { HookReceiver } from '../src/backend/hooks/receiver';

test('Claude is asked for exactly the events that every version with HTTP hooks knows', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'swb-hooks-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const { hooks } = JSON.parse(fs.readFileSync(new HookReceiver(folder, () => {}).configFor('s'), 'utf8'));
  // Before adding one: a name that Claude does not know makes versions up to 2.1.77 ignore all the others.
  const perTool = ['PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'PreToolUse'];
  assert.deepEqual(Object.keys(hooks).sort(), ['Notification', ...perTool, 'SessionStart', 'Stop', 'UserPromptSubmit']);
  for (const [event, [entry]] of Object.entries<any>(hooks)) {
    assert.equal(entry.matcher, perTool.includes(event) ? '*' : undefined);
    assert.equal(entry.hooks[0].type, 'http');
  }
});
