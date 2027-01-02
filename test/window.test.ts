import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Module from 'node:module';
import { test, type TestContext } from 'node:test';
import type * as ShellModule from '../src/backend/shell';
import type { SessionView } from '../src/common/model';
import { inert } from './entry';

const pages: EventEmitter[] = [];
const windows: (EventEmitter & { closed: number })[] = [];
const answers: ((answer: { response: number }) => void)[] = [];
let reloads = 0;

class FakeWindow extends EventEmitter {
  closed = 0;
  webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, reload: () => reloads++, isCrashed: () => false });
  constructor() {
    super();
    windows.push(this);
    pages.push(this.webContents);
  }
  loadFile = async () => {};
  isDestroyed = () => false;
  /** As Electron does it: ask first, and close unless somebody objects. */
  close() {
    let held = false;
    this.emit('close', { preventDefault: () => (held = true) });
    if (!held) this.closed++;
  }
}
const electron: Record<string | symbol, unknown> = {
  BrowserWindow: FakeWindow,
  dialog: { showMessageBox: () => new Promise((resolve) => answers.push(resolve)) },
};
const loader = Module as unknown as { _load(request: string, ...rest: unknown[]): unknown };
const load = loader._load;
loader._load = function (this: unknown, request: string, ...rest: unknown[]) {
  return request === 'electron' ? new Proxy(electron, { get: (target, name) => target[name] ?? inert }) : load.call(this, request, ...rest);
};
const { Shell }: typeof ShellModule = require('../src/backend/shell');

function opened(t: TestContext, phase = 'working') {
  t.mock.method(console, 'error', () => {});
  answers.length = reloads = 0;
  const shell = new Shell({ locale: () => 'en', say: (key) => key, alertsOn: () => false, sessions: () => [{ phase } as SessionView] });
  shell.open();
  return { shell, window: windows.at(-1)!, page: pages.at(-1)!, close: () => (windows.at(-1) as unknown as FakeWindow).close() };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('closing with busy sessions asks once, however often it is tried, and obeys the answer', async (t) => {
  const { window, close } = opened(t);
  close();
  close();
  assert.equal(answers.length, 1);
  answers[0]({ response: 1 }); // stay
  await settle();
  assert.equal(window.closed, 0);
  close();
  assert.equal(answers.length, 2); // it can be asked again
  answers[1]({ response: 0 });
  await settle();
  assert.equal(window.closed, 1);
});

test('closing with nothing going on asks nothing', (t) => {
  const { window, close } = opened(t, 'idle');
  close();
  assert.equal(answers.length, 0);
  assert.equal(window.closed, 1);
});

test('a page that crashes is loaded again, more slowly when it keeps crashing, and not while quitting', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const { shell, page } = opened(t);
  page.emit('render-process-gone', {}, { reason: 'clean-exit' });
  t.mock.timers.tick(10_000);
  assert.equal(reloads, 0);
  page.emit('render-process-gone', {}, { reason: 'crashed' });
  t.mock.timers.tick(1);
  assert.equal(reloads, 1);
  page.emit('render-process-gone', {}, { reason: 'crashed' });
  t.mock.timers.tick(1000);
  assert.equal(reloads, 1);
  t.mock.timers.tick(5000);
  assert.equal(reloads, 2);
  shell.allowClose();
  page.emit('render-process-gone', {}, { reason: 'crashed' });
  t.mock.timers.tick(20_000);
  assert.equal(reloads, 2);
});
