import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { pretend, standInProgram, withEnv } from './platform';

/** Something that can be called, constructed and asked for any property, and does nothing. */
export const inert: any = new Proxy(function () {}, {
  get: (_target, name) => (name === Symbol.toPrimitive ? () => '' : name === 'then' ? undefined : inert),
  apply: () => inert,
  construct: () => inert,
});

/**
 * Runs the real entry point, src/backend/index.ts, on stand-ins for Electron and node-pty, with two saved
 * sessions unless `prepare` arranges the data folder differently. It can be loaded once per test process, so each file using this has one test.
 */
export async function boot(t: TestContext, platform: NodeJS.Platform, env: Record<string, string> = {}, prepare?: (file: string) => void, lock = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swb-start-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const file = path.join(dir, 'switchboard.json');
  const agent = { id: 'x', label: 'x', exe: standInProgram(t) };
  const saved = (id: string) => ({ id, agent: 'x', title: id, dir: process.cwd(), born: 1 });
  // No language yet: the first thing the app does is pick one, which leaves something to save.
  fs.writeFileSync(file, JSON.stringify({ schema: 2, prefs: { userAgents: [agent] }, sessions: [saved('one'), saved('two')] }));
  prepare?.(file);
  withEnv(t, { SWB_USER_DATA: undefined, ...env });
  pretend(t, platform);

  /** What happened, in order. */
  const calls: string[] = [];
  const app = Object.assign(new EventEmitter(), {
    setAppUserModelId: () => {},
    requestSingleInstanceLock: () => lock,
    releaseSingleInstanceLock: () => calls.push('unlock'),
    getPath: () => dir,
    getLocale: () => 'en',
    whenReady: () => Promise.resolve(),
    quit: () => calls.push('quit'),
    exit: () => calls.push('exit'),
  });

  /** Message boxes shown so far. Each stays open until `dismiss` is called or its signal says so. */
  const boxes: { args: any[]; open: boolean; dismiss(): void }[] = [];
  const dialog = {
    showErrorBox: (_title: string, text: string) => calls.push(`error ${text}`),
    showMessageBoxSync: ({ message, detail }: any) => calls.push(`error ${message} ${detail}`),
    showMessageBox: (...args: any[]) =>
      new Promise((resolve) => {
        const box = { args, open: true, dismiss: () => ((box.open = false), resolve({ response: 0 })) };
        boxes.push(box);
        args.at(-1).signal?.addEventListener('abort', box.dismiss);
      }),
  };
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const listen = (name: string, handler: (...args: unknown[]) => unknown) => void handlers.set(name, handler);
  /** What the page does to call the app. */
  const call = async (name: string, ...args: unknown[]): Promise<any> => handlers.get(name)!({}, ...args);
  const tell = (name: string, ...args: unknown[]) => void handlers.get(name)!({}, ...args);
  let windows = 0;
  const BrowserWindow = function () {
    windows++;
    return inert;
  };
  const real: Record<string | symbol, unknown> = { app, dialog, BrowserWindow, ipcMain: { handle: listen, on: listen } };
  const electron = new Proxy(real, { get: (target, name) => target[name] ?? inert });

  /** Process ids of the agents that are running. They end only when a test removes them. */
  const agents = new Set<number>();
  const pty = {
    spawn: () => {
      const pid = 1_000_000_000 + agents.size;
      agents.add(pid);
      return { pid, onData: () => {}, onExit: () => {}, write: (data: string) => calls.push(`typed ${data}`), resize: () => {}, kill: () => calls.push('end') };
    },
  };
  t.mock.method(process, 'kill', (target: number, signal: unknown) => {
    if (!agents.has(Math.abs(target))) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    if (signal !== 0) calls.push(String(signal));
    return true;
  });

  // Leaving for real would end this test without a word.
  if (!lock) {
    t.mock.method(process, 'exit', (code: number) => {
      throw new Error(`process.exit(${code})`);
    });
  }

  const loader = Module as unknown as { _load(request: string, ...rest: unknown[]): unknown };
  const load = loader._load;
  t.mock.method(loader, '_load', function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === 'electron') return electron;
    return request === 'node-pty' ? pty : load.call(this, request, ...rest);
  });
  require('../src/backend/index');
  for (let waited = 0; !windows && !calls.length && waited < 5000; waited += 5) await pause(5);
  await pause(20); // whatever start-up does once the window is there

  let held = 0;
  const quit = () => void app.emit('will-quit', { preventDefault: () => held++ });
  // Also when the test fails: the hook receiver would keep this process, and the whole test run, going.
  t.after(() => {
    agents.clear();
    quit();
  });
  return { calls, agents, boxes, call, tell, file, windows: () => windows, quit, held: () => held, savedLocale: () => JSON.parse(fs.readFileSync(file, 'utf8')).prefs.locale };
}

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
