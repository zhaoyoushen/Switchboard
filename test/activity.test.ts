import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { ActivityTracker } from '../src/backend/detect/activity';
import type { SessionPort } from '../src/backend/detect/tracker';
import { CUSTOM_AGENT_TEMPLATE, type AgentSpec, type Phase, type SessionView } from '../src/common/model';

function tracked(t: TestContext, spec: Partial<AgentSpec> = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const view = { phase: 'idle', note: null } as unknown as SessionView;
  const port: SessionPort = {
    view,
    spec: { ...CUSTOM_AGENT_TEMPLATE, id: 'x', label: 'x', exe: 'x', ...spec },
    memo: {},
    report(phase: Phase, note) {
      view.phase = phase;
      if (note !== undefined) view.note = note;
    },
    save() {},
    hookConfig: () => '',
    holderOf: () => null,
  };
  const tracker = new ActivityTracker(port);
  tracker.started();
  t.mock.timers.tick(2000);
  return { view, tracker };
}

test('D9: a question that follows Enter at once turns the lamp yellow', (t) => {
  const { view, tracker } = tracked(t, { promptPattern: 'continue\\?', settleMs: 1000 });
  tracker.typed('\r');
  t.mock.timers.tick(50);
  tracker.output('\r\nContinue? ');
  t.mock.timers.tick(1100);
  assert.equal(view.phase, 'blocked');
  // and the answer is not mistaken for the question
  tracker.typed('\r');
  tracker.output('\r\nok');
  t.mock.timers.tick(1100);
  assert.equal(view.phase, 'finished');
});

test('Enter with nothing but an echo leaves the lamp alone', (t) => {
  const { view, tracker } = tracked(t, { promptPattern: 'continue\\?', settleMs: 1000 });
  tracker.typed('\r');
  tracker.output('\r\n$ ');
  t.mock.timers.tick(5000);
  assert.equal(view.phase, 'idle');
});
