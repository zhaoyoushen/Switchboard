import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { killTree } from '../src/backend/extensions/cli';
import { pretend } from './platform';

test('windows: a program that has ended is not killed by its number, which may be taken', (t) => {
  pretend(t, 'win32');
  const spawn = t.mock.method(childProcess, 'spawn', () => new EventEmitter());
  const child = { pid: 1_000_000_000, kill: () => true };
  killTree({ ...child, exitCode: 0, signalCode: null });
  killTree({ ...child, exitCode: null, signalCode: 'SIGTERM' });
  assert.equal(spawn.mock.callCount(), 0);
  killTree({ ...child, exitCode: null, signalCode: null });
  assert.deepEqual(spawn.mock.calls[0].arguments.slice(0, 2), ['taskkill', ['/pid', '1000000000', '/T', '/F']]);
});

test('unix: what it started is ended even when the program itself has gone', (t) => {
  pretend(t, 'linux');
  const kill = t.mock.method(process, 'kill', () => true);
  killTree({ pid: 1_000_000_000, kill: () => true, exitCode: 0, signalCode: null });
  assert.deepEqual(kill.mock.calls[0].arguments, [-1_000_000_000, 'SIGKILL']);
});
