import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentViews } from '../src/backend/agents/catalog';
import { DEFAULT_PREFS } from '../src/common/model';

/** As much of an element as the dialog touches. */
class FakeElement {
  value = '';
  textContent = '';
  checked = false;
  disabled = false;
  open = false;
  dataset = {};
  style: Record<string, string> = {};
  private readonly listeners: Record<string, (event: unknown) => void> = {};
  addEventListener(name: string, listener: (event: unknown) => void) {
    this.listeners[name] = listener;
  }
  fire(name: string) {
    this.listeners[name]?.({ preventDefault() {} });
  }
  replaceChildren() {}
  querySelectorAll() {
    return [];
  }
  focus() {}
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('D23: a session that is ready late leaves a dialog opened in the meantime alone', async () => {
  const elements = new Map<string, FakeElement>();
  const element = (name: string) => elements.get(name) ?? elements.set(name, new FakeElement()).get(name)!;
  const launches: { request: any; finish(result: unknown): void }[] = [];
  const answers: Record<string, (arg: any) => unknown> = {
    'prefs.get': () => structuredClone(DEFAULT_PREFS),
    'agent.all': () => agentViews(DEFAULT_PREFS),
    'session.launch': (request) => new Promise((finish) => launches.push({ request, finish })),
  };
  const bridge = { platform: 'linux', call: async (name: string, arg: unknown) => answers[name](arg) };
  const page = { getElementById: element, createElement: () => new FakeElement() };
  Object.assign(globalThis, { window: { switchboard: bridge }, document: page });
  const app: typeof import('../src/ui/app') = require('../src/ui/app');
  const { LaunchDialog }: typeof import('../src/ui/launchDialog') = require('../src/ui/launchDialog');
  await app.loadState();
  const launched: unknown[] = [];
  const dialog = new LaunchDialog({ launched: (session) => launched.push(session), manageAgents() {} });
  const [box, title, dir, go, problem] = ['launch-dlg', 'launch-title', 'launch-dir', 'launch-go', 'launch-problem'].map(element);
  const submit = (name: string, folder: string) => {
    title.value = name;
    dir.value = folder;
    element('launch-form').fire('submit');
  };
  /** Start one session, leave the dialog, and begin to fill it in for another. */
  const overtaken = async (name: string) => {
    await dialog.open();
    submit(name, `/${name}`);
    assert.equal(go.disabled, true);
    box.close();
    await dialog.open();
    assert.equal(go.disabled, false, 'the new dialog can be used at once');
    title.value = 'next';
    dir.value = '/next';
    return launches.at(-1)!;
  };
  const untouched = () => assert.deepEqual([box.open, title.value, dir.value, problem.textContent], [true, 'next', '/next', '']);

  (await overtaken('slow')).finish({ ok: true, session: 'slow' });
  await settle();
  untouched();
  assert.deepEqual(launched, ['slow'], 'the session itself appears');
  assert.equal(app.state.prefs.recentDir, '/slow', 'what was started, not what is being filled in');

  (await overtaken('bad')).finish({ ok: false, reason: 'no' });
  await settle();
  untouched();

  // The one started last keeps its button off until it is ready, whatever becomes of the one before.
  const first = await overtaken('one');
  submit('two', '/two');
  first.finish({ ok: true, session: 'one' });
  await settle();
  assert.deepEqual([box.open, go.disabled], [true, true]);
  launches.at(-1)!.finish({ ok: true, session: 'two' });
  await settle();
  assert.deepEqual([box.open, go.disabled], [false, false]);

  // Without a second dialog all is as before.
  await dialog.open();
  submit('plain', '/plain');
  launches.at(-1)!.finish({ ok: false, reason: 'no such folder' });
  await settle();
  assert.deepEqual([box.open, go.disabled, problem.textContent], [true, false, 'no such folder']);
});
