import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClaudeTracker } from '../src/backend/detect/claude';
import type { SessionPort } from '../src/backend/detect/tracker';
import { CUSTOM_AGENT_TEMPLATE, type Phase, type SessionView } from '../src/common/model';

function tracked() {
  const view = { id: 's', phase: 'idle', note: null, resumeToken: 'c' } as unknown as SessionView;
  const port: SessionPort = {
    view,
    spec: { ...CUSTOM_AGENT_TEMPLATE, id: 'claude', label: '', exe: '' },
    memo: {},
    report(phase: Phase, note) {
      view.phase = phase;
      if (note !== undefined) view.note = note;
    },
    save() {},
    hookConfig: () => '',
    tokenTaken: () => false,
  };
  const tracker = new ClaudeTracker(port);
  const event = (hook_event_name: string, more = {}) => tracker.hookEvent({ hook_event_name, session_id: 'c', ...more });
  const askPermission = () => {
    event('UserPromptSubmit', { prompt: 'do it' });
    event('PreToolUse', { tool_name: 'Bash' });
    event('PermissionRequest', { tool_name: 'Bash' });
    assert.equal(view.phase, 'blocked');
  };
  return { view, tracker, event, askPermission };
}

test('an approved tool that fails puts the session back to work', () => {
  const { view, event, askPermission } = tracked();
  askPermission();
  event('PostToolUseFailure', { tool_name: 'Bash', is_interrupt: false });
  assert.equal(view.phase, 'working');
  assert.deepEqual(view.note, { kind: 'prompt', text: 'do it' });
});

test('a tool cut short by the user ends the turn', () => {
  const { view, event } = tracked();
  event('UserPromptSubmit', { prompt: 'x' });
  event('PostToolUseFailure', { tool_name: 'Bash', is_interrupt: true });
  assert.equal(view.phase, 'finished');
});

test('a turn that ended without a Stop is over once Claude says it is idle', () => {
  const { view, event } = tracked();
  event('UserPromptSubmit', { prompt: 'x' });
  event('Notification', { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
  assert.equal(view.phase, 'finished');
});

test('Esc while working: the resting title, even split in two, ends the turn', () => {
  const { view, tracker, event } = tracked();
  event('UserPromptSubmit', { prompt: 'x' });
  tracker.typed('\x1b');
  tracker.output('\x1b]0;◐ Title\x07');
  assert.equal(view.phase, 'working');
  tracker.output('\x1b]0');
  tracker.output(';✳ Title\x07');
  assert.equal(view.phase, 'finished');
});

test('Esc in a permission dialog ends the turn', () => {
  const { view, tracker, askPermission } = tracked();
  askPermission();
  tracker.typed('\x1b');
  tracker.output('  ⎿  Interrupted · What should Claude do instead?');
  assert.equal(view.phase, 'finished');
  assert.deepEqual(view.note, { kind: 'prompt', text: 'do it' });
});

test('output means nothing without an interrupt key, or long after it', (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { view, tracker, event } = tracked();
  event('UserPromptSubmit', { prompt: 'x' });
  tracker.output('Interrupted');
  tracker.typed('\x1b[A'); // an arrow key, not Esc
  tracker.output('Interrupted');
  tracker.typed('\x1b');
  t.mock.timers.tick(4000);
  tracker.output('Interrupted');
  assert.equal(view.phase, 'working');
});
