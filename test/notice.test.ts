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
const waiting = `${file}.bak-waiting-18`;
const restored = `${file}.bak-restored-18`;
const broken = `${file}.bak-unusable-18`;
const none = { unread: [], unusable: [], recovered: [] };
const cases: [what: string, trouble: StateTrouble, zh: RegExp[], en: RegExp[]][] = [
  ['restored', { file, why: 'unusable', keptAs, source, saving: 'on', ...none }, [/较早的备份恢复/, /无法识别/, /已经缺失/, /另存为/], [/restored from an earlier copy/, /could not be understood/, /are missing/, /was kept as/]],
  ['no copy', { file, why: 'unusable', keptAs, source: null, saving: 'on', ...none }, [/无法载入/, /没有可用的备份.*空的/, /另存为/], [/could not be loaded/, /no earlier copy.*empty/, /was kept as/]],
  ['unreadable', { file, why: 'unreadable', keptAs: null, source, saving: 'off', ...none }, [/不会保存/, /打不开/, /都会丢失/, /仍在原处，没有改动/], [/will not be saved/, /could not be opened/, /will be gone/, /has not been changed/]],
  ['not kept, no copy', { file, why: 'unusable', keptAs: null, source: null, saving: 'off', ...none }, [/不会保存/, /没能另存/, /一开始是空的/, /仍在原处/], [/will not be saved/, /could not be copied/, /starts out empty/, /still in its place/]],
  ['cannot be written', { file, why: 'unusable', keptAs, source, saving: 'failing', ...none }, [/暂时无法保存/, /写入磁盘失败/, /再次尝试/, /另存为/], [/cannot be saved right now/, /writing to the disk failed/, /keep trying/, /was kept as/]],
  ['D4: no longer written', { file, why: 'unwritable', keptAs: null, source: null, saving: 'failing', ...none }, [/暂时无法保存/, /写不进去/, /能写入后就自动保存/, /仍在原处/], [/cannot be saved right now/, /could not be written/, /save as soon as/, /still in its place/]],
  ['gone', { file, why: 'missing', keptAs: null, source, saving: 'on', ...none }, [/较早的备份恢复/, /不见了/, /已经缺失/, /已不在原来的位置/], [/restored from an earlier copy/, /is gone/, /are missing/, /no longer in its place/]],
  ['copy unread, renamed', { file, why: 'unusable', keptAs, source: null, saving: 'on', unread: [waiting], unusable: [], recovered: [] }, [/备份无法读取/, /无法识别/, /暂时不在列表中/, /照常保存/, /内容没有改动/, /你可以做什么/, /另存为/], [/could not be read/, /could not be understood/, /missing from the list for now/, /saved as usual/, /has not been changed/, /What you can do/, /was kept as/]],
  ['gone, copy unread, renamed', { file, why: 'missing', keptAs: null, source: null, saving: 'on', unread: [waiting], unusable: [], recovered: [] }, [/备份无法读取/, /不见了/, /你可以做什么/, /已不在原来的位置/], [/could not be read/, /is gone/, /What you can do/, /no longer in its place/]],
  ['copy unread, in its place', { file, why: 'unusable', keptAs: null, source: null, saving: 'off', unread: [source], unusable: [], recovered: [] }, [/不会保存/, /无法识别/, /都会丢失/, /备份也无法读取.*空的/, /你可以做什么/, /仍在原处/], [/will not be saved/, /could not be understood/, /will be gone/, /could not be read either.*empty/, /What you can do/, /still in its place/]],
  ['neither can be read', { file, why: 'unreadable', keptAs: null, source: null, saving: 'off', unread: [source], unusable: [], recovered: [] }, [/不会保存/, /打不开/, /备份也无法读取/, /你可以做什么/], [/will not be saved/, /could not be opened/, /could not be read either/, /What you can do/]],
  ['copy still unread', { file, why: 'none', keptAs: null, source: null, saving: 'on', unread: [waiting], unusable: [], recovered: [] }, [/备份无法读取/, /仍然无法读取/, /照常保存/, /你可以做什么/], [/could not be read/, /still cannot be read/, /saved as usual/, /What you can do/]],
  ['copy read again', { file, why: 'none', keptAs: null, source: null, saving: 'on', unread: [], unusable: [], recovered: [restored] }, [/已找回/, /现在可以读取了/, /已加回列表/, /新建的会话也都还在/], [/are back/, /can be read again/, /added back to the list/, /still there/]],
  ['copy of no use, renamed', { file, why: 'missing', keptAs: null, source: null, saving: 'on', unread: [], unusable: [broken], recovered: [] }, [/无法载入/, /不见了/, /没有可用的备份.*空的/, /无法识别的备份在这里，内容没有改动/, /你可以做什么/, /不会再次提示/], [/could not be loaded/, /is gone/, /no earlier copy.*empty/, /has not been changed/, /What you can do/, /not be told again/]],
  ['copy of no use, in its place', { file, why: 'unusable', keptAs: null, source: null, saving: 'off', unread: [], unusable: [source], recovered: [] }, [/不会保存/, /可能已经损坏/, /都会丢失/, /备份也无法识别.*空的/, /不能改名保留/, /仍在原处/], [/will not be saved/, /may be damaged/, /will be gone/, /could not be understood either.*empty/, /could not be renamed/, /still in its place/]],
  ['state file unreadable, copy of no use', { file, why: 'unreadable', keptAs: null, source: null, saving: 'off', unread: [], unusable: [source], recovered: [] }, [/不会保存/, /打不开/, /备份也无法识别/], [/will not be saved/, /could not be opened/, /could not be understood either/]],
  ['copy opened at last, of no use', { file, why: 'none', keptAs: null, source: null, saving: 'on', unread: [], unusable: [broken], recovered: [] }, [/备份无法识别/, /这份备份的内容无法识别/, /不能自动找回/, /照常保存/, /不会再次提示/], [/could not be understood/, /content of that copy could not be understood/, /cannot be brought back automatically/, /saved as usual/, /not be told again/]],
  ['copy opened at last, of no use, disk full', { file, why: 'none', keptAs: null, source: null, saving: 'failing', unread: [], unusable: [broken], recovered: [] }, [/暂时无法保存/, /无法识别的备份在这里/], [/cannot be saved right now/, /could not be understood/]],
  ['renamed, state file not kept', { file, why: 'unusable', keptAs: null, source: null, saving: 'off', unread: [waiting], unusable: [], recovered: [] }, [/没能另存/, /备份也无法读取/], [/could not be copied/, /could not be read either/]],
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
      // whole paths, each on a line of its own
      assert.equal(lines.includes(trouble.keptAs ?? trouble.file), trouble.why !== 'none');
      for (const copy of [...trouble.unread, ...trouble.unusable, ...trouble.recovered]) assert.ok(lines.includes(copy));
      assert.equal(lines.includes(source), trouble.source !== null || [...trouble.unread, ...trouble.unusable].includes(source));
      if (!trouble.unread.length) assert.doesNotMatch(text, /读取权限，再|permission to read it, then/); // no use for a file that can be read
      if (trouble.saving !== 'on') assert.doesNotMatch(text, /不会再次提示|not be told again/); // it will: this cannot be saved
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
  const restored: StateTrouble = { file, why: 'unusable', keptAs, source, saving: 'on', ...none };
  const failing: StateTrouble = { file, why: 'unwritable', keptAs: null, source: null, saving: 'failing', ...none };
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

test('a failure to save is taken back once saving works, and the next one is told again', () => {
  const shell = new Shell({ locale: () => 'en', say: (key, vars) => translate('en', key, vars), alertsOn: () => false, sessions: () => [] });
  const failing = (): StateTrouble => ({ file, why: 'unwritable', keptAs: null, source: null, saving: 'failing', ...none });
  const messages = () => shell.notices().map(({ message }) => message);
  for (const confirmed of [true, false, true]) {
    shell.tellStateTrouble(failing());
    shell.tellStateTrouble(failing());
    assert.equal(messages().length, 1);
    if (confirmed) shell.dismissNotice(shell.notices()[0].id);
    shell.tellStateTrouble(failing());
    assert.equal(messages().length, confirmed ? 0 : 1);
    shell.savingWorks();
    assert.deepEqual(messages(), []);
  }

  // of a start, there is more to say than that
  const start: StateTrouble = { file, why: 'unusable', keptAs, source, saving: 'failing', unread: [], unusable: [`${file}.bak-waiting-17`], recovered: [waiting] };
  shell.tellStateTrouble(start);
  const [{ id }] = shell.notices();
  shell.savingWorks();
  const [now] = shell.notices();
  assert.equal(now.id, id);
  assert.match(now.message, /were restored/);
  assert.doesNotMatch(now.detail, /failed|cannot be saved|Do not delete/);
  for (const part of [keptAs, source, waiting, 'It may be renamed later']) assert.ok(now.detail.includes(part), part);
  shell.dismissNotice(id);
  shell.savingWorks();
  assert.deepEqual(messages(), [], 'what the user has confirmed does not come back');
});

test('D29: what is said about damaged sessions', () => {
  const damaged = `${file}.bak-unusable-19`;
  const partial = { ...none, partial: [damaged] };
  const cases: [trouble: StateTrouble, zh: RegExp[], en: RegExp[]][] = [
    [{ file, why: 'partly', keptAs, source: null, saving: 'on', ...none }, [/^有些保存的会话已经损坏/, /其余的会话和设置都已载入/, /另存为/], [/^Some of your saved sessions are damaged/, /all other sessions and your settings are/, /was kept as/]],
    [{ file, why: 'partly', keptAs, source: null, saving: 'failing', ...none }, [/^会话和设置暂时无法保存/, /有些会话已经损坏/, /另存为/], [/cannot be saved right now/, /are damaged/, /was kept as/]],
    [{ file, why: 'partly', keptAs: null, source: null, saving: 'off', ...none }, [/不会保存/, /没能把这个文件另存/, /仍在原处/], [/will not be saved/, /could not be copied/, /still in its place/]],
    [{ file, why: 'unusable', keptAs, source: damaged, saving: 'on', ...partial }, [/较早的备份恢复/, /有些会话已经损坏，没有载入/, /请不要删除它/], [/restored from an earlier copy/, /could not be loaded; the others are/, /Do not delete it/]],
    [{ file, why: 'unusable', keptAs: null, source: `${file}.bak`, saving: 'off', ...none, partial: [`${file}.bak`] }, [/不会保存/, /现在不能改名保留/], [/will not be saved/, /could not be renamed/]],
    [{ file, why: 'none', keptAs: null, source: null, saving: 'on', ...partial }, [/^有些保存的会话已经损坏/, /用到了它的一份备份/, /请不要删除它/], [/^Some of your saved sessions/, /an earlier copy of it was used/, /Do not delete it/]],
  ];
  for (const [trouble, zh, en] of cases) {
    for (const [locale, expected] of [['zh', zh], ['en', en]] as const) {
      const shell = new Shell({ locale: () => locale, say: (key, vars) => translate(locale, key, vars), alertsOn: () => false, sessions: () => [] });
      shell.tellStateTrouble(trouble);
      const [{ message, detail }] = shell.notices();
      for (const part of expected) assert.match(`${message}\n${detail}`, part);
      for (const copy of trouble.partial ?? []) assert.ok(detail.split('\n').includes(copy));
      assert.doesNotMatch(detail, /可以删除|you can delete|是空的|empty|[{}]/);
    }
  }
});

// Every mix of what can have happened to the state file and to earlier copies, with each way of saving.
const mixes: Omit<StateTrouble, 'saving'>[] = [];
const recoveredMixes = [[], [restored], [restored, waiting]];
for (const why of ['none', 'missing', 'unusable', 'unreadable'] as const)
  for (const recovered of recoveredMixes)
    for (const from of why === 'none' ? [null] : [null, source, ...recovered.slice(0, 1)])
      for (const unread of [[], [`${file}.bak-waiting-20`], [source]])
        for (const unusable of [[], [broken], [broken, `${file}.bak-unusable-21`], [source]])
          for (const kept of why === 'unusable' ? [keptAs, null] : [null]) mixes.push({ file, why, keptAs: kept, source: from, unread, unusable, recovered });

const wording = {
  zh: {
    mayDelete: '确认会话都在之后可以删除：',
    notYet: /先不要删除上面的备份：.*重新启动 Switchboard。启动后不再提示“无法保存”或“不会保存”，才说明已经保存成功，那时再删。/,
    // about copies whose sessions are not in the list
    unread: /请不要删除它，除非确定不再需要里面的会话；移走或删除后，就不会再有这条提示。/,
    deleting: /删|清理|移除/,
    once: /不会再次提示/,
  },
  en: {
    mayDelete: 'The copy is still here; you can delete it once you have checked your sessions:',
    notYet: /Do not delete the copies above yet: .*start it again\. Saving has worked only when it starts without saying that something cannot or will not be saved\. Delete them only then\./,
    unread: /Do not delete it unless you are sure you no longer need them; once it is moved away or deleted, this message stops\./,
    deleting: /delet|remov|discard/i,
    once: /not be told again/,
  },
};

for (const locale of ['zh', 'en'] as const) {
  for (const saving of ['on', 'failing', 'off'] as const) {
    test(`a copy may be deleted only once its sessions are saved: ${saving}, ${locale}`, () => {
      const { mayDelete, notYet, unread, deleting, once } = wording[locale];
      for (const mix of mixes) {
        const shell = new Shell({ locale: () => locale, say: (key, vars) => translate(locale, key, vars), alertsOn: () => false, sessions: () => [] });
        shell.tellStateTrouble({ ...mix, saving });
        const [{ message, detail }] = shell.notices();
        const text = `${message}\n${detail}`;
        const back = mix.recovered.some((copy) => copy !== mix.source);
        const what = JSON.stringify({ ...mix, saving });
        assert.equal(text.includes(mayDelete), back && saving === 'on', what);
        // also when the whole list comes from a copy
        assert.equal(notYet.test(text), (back || !!mix.source) && saving !== 'on', what);
        if (saving !== 'on') assert.doesNotMatch(text.replace(notYet, '').replace(unread, ''), deleting, what);
        // otherwise it may be told of again at the next start
        assert.equal(once.test(text), saving === 'on' && mix.why !== 'unreadable' && mix.unusable.length > 0 && !mix.unusable.includes(source), what);
        assert.doesNotMatch(text, /[{}]/, what);
      }
    });
  }
}

test('what the user is told to look for, before deleting a copy, is what a start that cannot save says', () => {
  for (const [locale, failing, off] of [['zh', '无法保存', '不会保存'], ['en', 'cannot be saved', 'will not be saved']] as const) {
    assert.ok(translate(locale, 'state.failing').includes(failing));
    assert.ok(translate(locale, 'state.unsaved').includes(off));
  }
});
