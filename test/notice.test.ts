import assert from 'node:assert/strict';
import Module from 'node:module';
import { test } from 'node:test';
import type * as ShellModule from '../src/backend/shell';
import type { Notice } from '../src/common/ipc';
import type { StateTrouble } from '../src/backend/state';
import { translate } from '../src/common/locale';
import { inert } from './entry';

const loader = Module as unknown as { _load(request: string, ...rest: unknown[]): unknown };
const load = loader._load;
loader._load = function (this: unknown, request: string, ...rest: unknown[]) {
  if (request !== 'electron') return load.call(this, request, ...rest);
  return new Proxy({}, { get: () => inert });
};
const { Shell }: typeof ShellModule = require('../src/backend/shell');

const file = '/data/switchboard.json';
const keptAs = `${file}.unreadable-17`;
const source = `${file}.bak`;
const cases: [what: string, trouble: StateTrouble, zh: RegExp[], en: RegExp[]][] = [
  ['restored', { file, why: 'unusable', keptAs, source, saving: 'on' }, [/较早的备份恢复/, /无法识别/, /已经缺失/, /另存为/], [/restored from an earlier copy/, /could not be understood/, /are missing/, /was kept as/]],
  ['no copy', { file, why: 'unusable', keptAs, source: null, saving: 'on' }, [/无法载入/, /没有可用的备份.*空的/, /另存为/], [/could not be loaded/, /no earlier copy.*empty/, /was kept as/]],
  ['unreadable', { file, why: 'unreadable', keptAs: null, source, saving: 'off' }, [/不会保存/, /打不开/, /都会丢失/, /仍在原处，没有改动/], [/will not be saved/, /could not be opened/, /will be gone/, /has not been changed/]],
  ['not kept, no copy', { file, why: 'unusable', keptAs: null, source: null, saving: 'off' }, [/不会保存/, /没能另存/, /一开始是空的/, /仍在原处/], [/will not be saved/, /could not be copied/, /starts out empty/, /still in its place/]],
  ['cannot be written', { file, why: 'unusable', keptAs, source, saving: 'failing' }, [/暂时无法保存/, /写入磁盘失败/, /再次尝试/, /另存为/], [/cannot be saved right now/, /writing to the disk failed/, /keep trying/, /was kept as/]],
  ['D4: no longer written', { file, why: 'unwritable', keptAs: null, source: null, saving: 'failing' }, [/暂时无法保存/, /写不进去/, /能写入后就自动保存/, /仍在原处/], [/cannot be saved right now/, /could not be written/, /save as soon as/, /still in its place/]],
  ['copy unreadable', { file, why: 'missing', keptAs: null, source: null, unreadCopy: source, saving: 'off' }, [/不会保存/, /不见了/, /备份也打不开/, /已不在原来/], [/will not be saved/, /is gone/, /could not be opened either/, /no longer in its place/]],
  ['gone', { file, why: 'missing', keptAs: null, source, saving: 'on' }, [/较早的备份恢复/, /不见了/, /已经缺失/, /已不在原来的位置/], [/restored from an earlier copy/, /is gone/, /are missing/, /no longer in its place/]],
];

for (const [what, trouble, zh, en] of cases) {
  for (const [locale, expected] of [['zh', zh], ['en', en]] as const) {
    test(`the message says what happened, what it means and where the file is: ${what}, ${locale}`, () => {
      const shell = new Shell({ locale: () => locale, say: (key, vars) => translate(locale, key, vars), alertsOn: () => false, sessions: () => [] });
      shell.tellStateTrouble(trouble);
      const [{ message, detail }] = shell.notices();
      const text = `${message}\n${detail}`;
      for (const part of expected) assert.match(text, part);
      const lines = text.split('\n');
      if (trouble.saving === 'failing') assert.doesNotMatch(message, /恢复|restored/);
      assert.ok(lines.includes(trouble.keptAs ?? trouble.file)); // the whole path, on a line of its own
      assert.equal(lines.includes(source), (trouble.source ?? trouble.unreadCopy) !== undefined && (trouble.source ?? trouble.unreadCopy) !== null);
      if (trouble.why === 'unwritable') assert.doesNotMatch(text, /备份|earlier copy/);
      assert.doesNotMatch(text, /[{}…]|如果有|if there/);
    });
  }
}

test('D24: notices wait for the user, follow the language, and are not repeated once confirmed', () => {
  let locale: 'zh' | 'en' = 'en';
  const shell = new Shell({ locale: () => locale, say: (key, vars) => translate(locale, key, vars), alertsOn: () => false, sessions: () => [] });
  const pushed: Notice[][] = [];
  shell.push = (...[name, notices]: any[]) => void (name === 'notice.changed' && pushed.push(notices));
  const restored: StateTrouble = { file, why: 'unusable', keptAs, source, saving: 'on' };
  const failing: StateTrouble = { file, why: 'unwritable', keptAs: null, source: null, saving: 'failing' };
  shell.tellStateTrouble(restored);
  shell.tellStateTrouble(failing);
  shell.tellStateTrouble({ ...failing }); // still not saved
  const [first, second] = shell.notices();
  assert.equal(shell.notices().length, 2);
  assert.match(first.message, /restored/);
  assert.match(second.message, /cannot be saved/);
  locale = 'zh';
  assert.match(shell.notices()[0].message, /备份恢复/);

  shell.dismissNotice(first.id);
  assert.deepEqual(shell.notices().map(({ id }) => id), [second.id]);
  shell.dismissNotice(second.id);
  shell.dismissNotice(99);
  shell.tellStateTrouble({ ...failing });
  assert.deepEqual(shell.notices(), []);
  assert.deepEqual(pushed.map((notices) => notices.length), [1, 2, 1, 0, 0]);
});
