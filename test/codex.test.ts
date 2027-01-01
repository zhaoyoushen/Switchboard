import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { agentSpec } from '../src/backend/agents/catalog';
import { CodexTracker } from '../src/backend/detect/codex';
import type { SessionPort } from '../src/backend/detect/tracker';
import { codexThreadIn, DEFAULT_PREFS, withoutThreadId, type Phase, type SessionView } from '../src/common/model';
import { pretend, withEnv } from './platform';

const A = '01a2d386-4da5-7871-a650-7e0e60000001';
const B = '01a2d386-9999-7871-a650-7e0e60000002';
const cut = (id: string) => id.slice(0, 29);

const title = (id: string) => `\x1b]0;first hello | proj | ${cut(id)}...\x07`;
const state = (name: string) => `\x1b]7501;state=${name}:app=codex\x1b\\`;
const notice = (text: string) => `\x1b]9;${text}\x07`;

/** Sessions of Codex in one folder, sharing one Codex home. */
function codexes(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'swb-codex-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  withEnv(t, { CODEX_HOME: home });
  const day = path.join(home, 'sessions', '2026', '12', '31');
  fs.mkdirSync(day, { recursive: true });
  /** What Codex does when the first message of a conversation is sent. */
  const record = (id: string, cwd = home) =>
    fs.writeFileSync(path.join(day, `rollout-2026-12-31T10-00-00-${id}.jsonl`), `${JSON.stringify({ payload: { id, cwd, pad: 'x'.repeat(21_000) } })}\n`);

  const all: { view: SessionView; memo: Record<string, string> }[] = [];
  const session = (name: string, saved: { resumeToken?: string; memo?: Record<string, string> } = {}) => {
    const view = { id: name, title: name, dir: home, phase: 'idle', note: null, resumeToken: saved.resumeToken ?? '' } as unknown as SessionView;
    const memo = { ...(saved.memo ?? { used: '' }) };
    all.push({ view, memo });
    const phases: Phase[] = [];
    const port: SessionPort = {
      view,
      spec: { ...agentSpec(DEFAULT_PREFS, 'codex')!, exe: path.join(home, 'no-such-codex') },
      memo,
      report(phase, note) {
        if (phase !== view.phase) phases.push(phase);
        view.phase = phase;
        if (note !== undefined) view.note = note;
      },
      save() {},
      hookConfig: () => '',
      holderOf: (thread) => all.find((other) => other.view !== view && other.memo.thread === thread)?.view.title ?? null,
    };
    const tracker = new CodexTracker(port);
    const start = (resume: boolean) => {
      const args = tracker.launchArgs(resume && tracker.resumable());
      view.phase = 'idle';
      tracker.started();
      return args.filter((arg) => arg !== '-c' && !arg.startsWith('tui.'));
    };
    return { view, memo, phases, tracker, start, says: (text: string) => tracker.output(text), note: () => (view.note as any)?.key as string | undefined };
  };
  return { home, record, session };
}

test('the id is read from the end of the title, and only there', () => {
  assert.equal(codexThreadIn(`first hello | proj | ${cut(A)}...`), cut(A));
  assert.equal(codexThreadIn(`${A} | proj | ${cut(A)}...`), cut(A));
  assert.equal(codexThreadIn(`proj | ${cut(A)}... ⠋`), cut(A), 'some versions draw a spinner behind it');
  assert.equal(codexThreadIn(`${A} | proj`), null, 'a title that quotes an id');
  assert.equal(codexThreadIn('hello | proj'), null);
  assert.equal(codexThreadIn(`hello | ${A.slice(0, 20)}`), null);
  assert.equal(withoutThreadId(`first hello | proj | ${cut(A)}...`), 'first hello | proj');
});

for (const platform of ['linux', 'win32'] as const) {
  test(`${platform}: two sessions in one folder each return to their own conversation`, (t) => {
    pretend(t, platform);
    const { record, session } = codexes(t);
    const [one, two] = [session('one'), session('two')];
    assert.deepEqual([one.start(false), two.start(false)], [[], []]);
    one.says(title(A));
    two.says(title(B));
    // the later one speaks first: neither folder nor time tells them apart
    record(B);
    two.says(state('working'));
    record(A);
    one.says(state('working'));
    two.says(state('done'));
    one.says(state('done'));
    assert.deepEqual([one.view.resumeToken, two.view.resumeToken], [A, B]);
    assert.deepEqual([one.start(true), two.start(true)], [['resume', A], ['resume', B]]);
  });
}

test('D2: a session that was quit during its first turn returns to its conversation', (t) => {
  const { record, session } = codexes(t);
  const one = session('one');
  one.start(false);
  one.says(title(A));
  record(A);
  one.says(state('working'));
  const later = session('later', { memo: { ...one.memo }, resumeToken: one.view.resumeToken });
  one.memo.thread = '';
  assert.deepEqual(later.start(true), ['resume', A]);
});

test('a conversation opened from within Codex is the one to return to', (t) => {
  const { record, session } = codexes(t);
  const one = session('one');
  record(A);
  record(B);
  one.start(false);
  one.says(title(A));
  assert.equal(one.view.resumeToken, A);
  one.says(title(B));
  assert.deepEqual(one.start(true), ['resume', B]);
  one.says(title('01a2d386-aaaa-7871-a650-7e0e60000003')); // /new, and nothing said yet
  assert.equal(one.view.resumeToken, '');
  assert.deepEqual(one.start(true), [], 'there is nothing to return to');
});

test('a title cannot make a session take a conversation of another folder, or one that does not exist', (t) => {
  const { record, session } = codexes(t);
  const one = session('one');
  record(A, '/somewhere/else');
  one.start(false);
  one.says(title(A));
  one.says(state('working'));
  one.says(state('done'));
  assert.equal(one.view.resumeToken, '');
  assert.deepEqual(one.start(true), ['resume'], 'the user picks');
  assert.equal(one.note(), 'note.pickConversation');
});

test('a session of an earlier version is not attached by guesswork: the user picks, and the saved id is kept', (t) => {
  const { record, session } = codexes(t);
  record(A);
  record(B);
  const old = session('old', { resumeToken: A, memo: {} });
  assert.deepEqual(old.start(true), ['resume']);
  assert.deepEqual([old.view.phase, old.note(), old.view.resumeToken], ['blocked', 'note.pickConversation', A]);
  old.tracker.typed('x'); // searching the list
  assert.equal(old.view.phase, 'blocked');
  old.tracker.typed('\r');
  old.says(title(B));
  assert.deepEqual([old.view.phase, old.view.resumeToken], ['idle', B]);
  assert.deepEqual(old.start(true), ['resume', B]);
});

test('a conversation that another session has open is not attached again without a word', (t) => {
  const { record, session } = codexes(t);
  record(A);
  session('one', { memo: { thread: cut(A), used: '1' }, resumeToken: A });
  const two = session('two', { memo: { thread: cut(A), used: '1' }, resumeToken: A });
  assert.deepEqual(two.start(true), ['resume']);
  assert.deepEqual([two.view.phase, two.note(), (two.view.note as any).vars.name], ['blocked', 'note.pickOther', 'one']);

  const three = session('three');
  three.start(false);
  three.says(title(A)); // picked inside Codex
  three.says(state('idle'));
  assert.deepEqual([three.view.phase, three.note()], ['blocked', 'note.sharedConversation']);
  three.says(title(B));
  assert.equal(three.view.phase, 'idle', 'settled by going elsewhere');
});

test('D3: an approval is seen and left again, though Codex keeps drawing', (t) => {
  const { session } = codexes(t);
  const one = session('one');
  one.start(false);
  const draw = () => {
    for (let i = 0; i < 100; i++) {
      one.says('\x1b[2K• Working (esc to interrupt) Would you like to run this? You approved it');
      t.mock.timers.tick(100);
    }
  };
  one.says(title(A) + state('idle'));
  one.tracker.typed('\r');
  one.says(state('working'));
  draw();
  one.says(notice('Approval requested: touch x') + state('blocked'));
  draw();
  assert.deepEqual([one.view.phase, one.view.note], ['blocked', { kind: 'plain', text: 'Approval requested: touch x' }]);
  one.tracker.typed('y');
  one.says(state('working'));
  draw();
  one.says(notice('All done') + state('done'));
  draw();
  assert.deepEqual([one.view.phase, one.view.note], ['finished', { kind: 'plain', text: 'All done' }]);
  assert.deepEqual(one.phases, ['working', 'blocked', 'working', 'finished']);
});

test('D3: a Codex that does not announce its state turns yellow by its notification, and leaves it by the answer', (t) => {
  const { session } = codexes(t);
  const one = session('one');
  one.start(false);
  t.mock.timers.tick(2000);
  one.tracker.typed('\r');
  t.mock.timers.tick(300);
  one.says('thinking');
  one.says(notice('Approval requested: touch x'));
  assert.equal(one.view.phase, 'blocked');
  one.tracker.typed('\x1b[B'); // looking at the choices
  assert.equal(one.view.phase, 'blocked');
  one.tracker.typed('y');
  assert.equal(one.view.phase, 'working');
  one.says('✔ You approved codex to run touch x');
  t.mock.timers.tick(300);
  one.says(notice('done'));
  assert.equal(one.view.phase, 'finished');
});
