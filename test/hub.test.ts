import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as NodePty from 'node-pty';
import { SessionHub, type HubListener, type HubServices } from '../src/backend/terminal/hub';
import { CUSTOM_AGENT_TEMPLATE } from '../src/common/model';

const pty: typeof NodePty = require('node-pty');

test('a saved session that cannot start does not keep the next one from starting', (t) => {
  t.mock.method(console, 'error', () => {});
  const spawn = t.mock.method(pty, 'spawn', () => ({ pid: 1_000_000_000, onData: () => {}, onExit: () => {} }));
  const saved = (id: string) => ({ id, agent: id, title: id, dir: process.cwd(), resumeToken: '', memo: {}, born: 0, extraArgs: '' });
  const services = {
    vault: { sessions: [saved('bad'), saved('good')] },
    locale: () => 'en',
    say: (key: string) => key,
    specFor: (id: string) => ({ ...CUSTOM_AGENT_TEMPLATE, id, label: id, exe: id === 'bad' ? 5 : process.execPath }),
  } as unknown as HubServices;
  const listener: HubListener = { output: () => {}, changed: () => {}, phaseMoved: () => {}, gone: () => {} };

  const hub = new SessionHub(services, listener);
  hub.reopenSaved();
  assert.deepEqual(hub.views().map((view) => view.phase), ['ended', 'idle']);
  assert.equal(spawn.mock.callCount(), 1);
});
