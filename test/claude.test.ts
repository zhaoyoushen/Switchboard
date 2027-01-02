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
    holderOf: () => null,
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
  tracker.output('  ⎿ \x1b[1CInterrupted\x1b[1C·\x1b[38;5;246m What\x1b[1Cshould\x1b[1CClaude\x1b[1Cdo instead?');
  assert.equal(view.phase, 'finished');
  assert.deepEqual(view.note, { kind: 'prompt', text: 'do it' });
});

test('output means nothing without an interrupt key, or long after it', (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { view, tracker, event } = tracked();
  event('UserPromptSubmit', { prompt: 'x' });
  tracker.output('\x1b]0;✳ T\x07');
  tracker.typed('\x1b[A'); // an arrow key, not Esc
  tracker.output('\x1b]0;✳ T\x07');
  tracker.typed('\x1b');
  t.mock.timers.tick(4000);
  tracker.output('\x1b]0;✳ T\x07');
  assert.equal(view.phase, 'working');
});

test('the word alone, or an old sentence drawn again, does not end a turn in progress', () => {
  const { view, tracker, event, askPermission } = tracked();
  event('UserPromptSubmit', { prompt: 'x' });
  tracker.typed('\x1b');
  tracker.output('read: Interrupted system call\r\n');
  tracker.output('  ⎿  Interrupted · What should Claude do instead?');
  assert.equal(view.phase, 'working');
  askPermission();
  tracker.typed('\x1b');
  tracker.output('read: Interrupted system call\r\n');
  assert.equal(view.phase, 'blocked');
});

for (const ending of ['PostToolUse', 'PostToolUseFailure']) {
  test(`${ending} of one tool leaves another one waiting for permission`, () => {
    const { view, tracker, event } = tracked();
    const asking = { tool_name: 'Bash', tool_input: { command: 'rm x' } };
    event('UserPromptSubmit', { prompt: 'x' });
    event('PermissionRequest', asking);
    event(ending, { tool_name: 'Bash', tool_input: { command: 'ls y' } });
    event(ending, { tool_name: 'Read', tool_input: { file_path: 'z' } });
    assert.equal(view.phase, 'blocked');
    assert.equal(view.note?.kind, 'keyed');
    tracker.typed('\x1b[B'); // moving between the choices is no answer
    event(ending, { tool_name: 'Read', tool_input: { file_path: 'z' } });
    assert.equal(view.phase, 'blocked');
    event(ending, asking);
    assert.equal(view.phase, 'working');
    assert.deepEqual(view.note, { kind: 'prompt', text: 'x' });
  });
}

test('two tools waiting: the first answer does not settle the second', () => {
  const { view, tracker, event } = tracked();
  const [one, two] = ['a', 'b'].map((command) => ({ tool_name: 'Bash', tool_input: { command } }));
  event('PermissionRequest', one);
  event('PermissionRequest', two);
  tracker.typed('\r');
  event('PostToolUse', one);
  assert.equal(view.phase, 'blocked');
  tracker.typed('1');
  event('PostToolUseFailure', two);
  assert.equal(view.phase, 'working');
});

test('after a refusal, which has no event of its own, the next tool puts the session back to work', () => {
  const { view, tracker, event } = tracked();
  event('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'rm x' } });
  tracker.typed('3');
  event('PostToolUse', { tool_name: 'Read', tool_input: { file_path: 'z' } });
  assert.equal(view.phase, 'working');
});

test('a question to the user outlasts other tools as well', () => {
  const { view, event } = tracked();
  const question = { tool_name: 'AskUserQuestion', tool_input: { questions: [] } };
  event('PreToolUse', question);
  event('PermissionRequest', question);
  event('PostToolUseFailure', { tool_name: 'Read', tool_input: {} });
  assert.equal(view.phase, 'blocked');
  event('PostToolUse', question);
  assert.equal(view.phase, 'working');
});

const REFUSED = '\x1b[H\r\x1b[1B Did not run 1 call\r\x1b[1B  ⎿  Interrupted · What should Claude do instead?';
for (const key of ['3', '4', '\r']) {
  test(`choosing "No" in a permission dialog with ${JSON.stringify(key)} ends the turn`, () => {
    const { view, tracker, askPermission } = tracked();
    askPermission();
    tracker.typed(key);
    tracker.output('\x1b(B\x0f\x1b[?2004h');
    assert.equal(view.phase, 'blocked');
    tracker.output(REFUSED); // as recorded from Claude Code: no hook event, and no new title
    assert.equal(view.phase, 'finished');
  });
}

test('approving does not end the turn, even when an older refusal is drawn again', () => {
  const { view, tracker, event, askPermission } = tracked();
  askPermission();
  tracker.typed('1');
  tracker.output('\x1b]0;◐ Mock title\x07');
  tracker.output(REFUSED);
  assert.equal(view.phase, 'blocked');
  event('PostToolUse', { tool_name: 'Bash' });
  assert.equal(view.phase, 'working');
  askPermission();
  tracker.typed('1');
  tracker.output('\x1b]0;✳ Mock title\x07'); // a title at rest proves nothing after this key
  assert.equal(view.phase, 'blocked');
});

test('an answered question is over although its event carries the answers as well', () => {
  const { view, event } = tracked();
  const questions = [{ question: 'Pick a color?', options: [{ label: 'Red' }] }];
  event('UserPromptSubmit', { prompt: 'x' });
  event('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions } });
  event('PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: { questions } });
  event('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions, answers: { 'Pick a color?': 'Red' }, annotations: {} } });
  assert.equal(view.phase, 'working');
});
