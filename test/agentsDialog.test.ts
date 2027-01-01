import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { agentSpec, agentViews, storeAgent } from '../src/backend/agents/catalog';
import { DEFAULT_PREFS, type AgentSpec, type Prefs } from '../src/common/model';

const PAGE = fs.readFileSync('src/ui/index.html', 'utf8');

/** As much of an element as the dialog touches. */
class FakeElement {
  value = '';
  textContent = '';
  className = '';
  hidden = false;
  disabled = false;
  open = false;
  focused = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: unknown[] = [];
  private readonly listeners: Record<string, (event: unknown) => void> = {};
  addEventListener(name: string, listener: (event: unknown) => void) {
    this.listeners[name] = listener;
  }
  fire(name: string) {
    this.listeners[name]?.({ preventDefault() {} });
  }
  append() {}
  replaceChildren(...children: unknown[]) {
    this.children = children;
  }
  showModal() {
    this.open = true;
  }
  focus() {
    this.focused = true;
  }
}

/** One object for all tests: src/ui/app.ts picks it up when it is first loaded. */
const bridge = { call: async (_name: string, _arg: unknown): Promise<unknown> => undefined };

/** The dialog, open on agent `id`, with the real main-process code behind it. */
async function openDialog(id: string, locale: 'zh' | 'en' = 'en', saved: Partial<Prefs> = {}) {
  const elements = new Map<string, FakeElement>();
  const element = (name: string) => {
    if (!PAGE.includes(`id="${name}"`)) return null;
    if (!elements.has(name)) elements.set(name, new FakeElement());
    return elements.get(name)!;
  };
  let prefs: Prefs = { ...structuredClone(DEFAULT_PREFS), ...saved, locale };
  const saves: AgentSpec[] = [];
  const answers: Record<string, (arg: any) => unknown> = {
    'prefs.get': () => prefs,
    'agent.all': () => agentViews(prefs),
    'agent.save': (spec: AgentSpec) => {
      saves.push(spec);
      prefs = { ...prefs, ...storeAgent(prefs, spec) };
      return agentViews(prefs);
    },
  };
  bridge.call = async (name, arg) => answers[name](arg);
  const page = { getElementById: element, createElement: () => new FakeElement() };
  Object.assign(globalThis, { window: { switchboard: bridge }, document: page });

  const app: typeof import('../src/ui/app') = require('../src/ui/app');
  const { AgentsDialog }: typeof import('../src/ui/agentsDialog') = require('../src/ui/agentsDialog');
  await app.loadState();
  const dialog = new AgentsDialog(() => {});
  await dialog.open(id);
  if (!id) element('agent-add')!.fire('click');
  const field = (name: string) => element(`agent-${name}`)!;
  const save = async () => {
    field('form').fire('submit');
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { field, save, saves, problem: () => field('problem').textContent, stored: (which: string) => agentSpec(prefs, which)! };
}

test('the browser does not check the agent form: it would refuse hidden fields without a word', () => {
  assert.match(PAGE, /<form id="agent-form"[^>]*\bnovalidate\b/);
});

test('Claude can be given another command and arguments; its hidden settings stay as they are', async () => {
  const { field, save, problem, stored } = await openDialog('claude');
  assert.equal(field('guessing').hidden, true);
  field('exe').value = ' /opt/node/bin/claude ';
  field('args').value = '--model opus';
  await save();
  assert.equal(problem(), '');
  const { exe, baseArgs, settleMs, promptPattern } = stored('claude');
  assert.deepEqual({ exe, baseArgs, settleMs, promptPattern }, { exe: '/opt/node/bin/claude', baseArgs: '--model opus', settleMs: 0, promptPattern: '' });
});

test('Codex and custom agents are saved with their pattern and timeout', async () => {
  const codex = await openDialog('codex');
  codex.field('pattern').value = 'sure\\?';
  codex.field('settle').value = '750';
  await codex.save();
  assert.equal(codex.stored('codex').promptPattern, 'sure\\?');
  assert.equal(codex.stored('codex').settleMs, 750);

  const own = await openDialog('');
  own.field('exe').value = 'aider';
  own.field('pattern').value = '';
  own.field('settle').value = '500';
  await own.save();
  assert.equal(own.saves.length, 1);
  const { exe, promptPattern, settleMs } = own.saves[0];
  assert.deepEqual({ exe, promptPattern, settleMs }, { exe: 'aider', promptPattern: '', settleMs: 500 });
});

const REFUSED: [field: string, value: string, zh: RegExp, en: RegExp][] = [
  ['exe', '  ', /^命令：/, /^Command:/],
  ['pattern', '(', /^"等待中"关键词：/, /^"Waiting" keywords:/],
  ['settle', '499', /^安静多久.*500/, /^Silence.*500/],
  ['settle', '', /^安静多久.*500/, /^Silence.*500/],
  ['settle', '-1000', /^安静多久.*500/, /^Silence.*500/],
  ['settle', '3600001', /^安静多久.*3600000/, /^Silence.*3600000/],
];
for (const [name, value, zh, en] of REFUSED) {
  for (const [locale, wording] of [['zh', zh], ['en', en]] as const) {
    test(`${locale}: ${name} "${value}" is refused, with a word about what to change`, async () => {
      const { field, save, saves, problem } = await openDialog('', locale);
      field('exe').value = 'aider';
      field(name).value = value;
      await save();
      assert.equal(saves.length, 0);
      assert.match(problem(), wording);
      assert.ok(field(name).focused);
    });
  }
}

test('D20: a silence of an hour is accepted; a longer one saved earlier stays as it is until the agent is edited', async () => {
  const own = await openDialog('codex');
  own.field('settle').value = '3600000';
  await own.save();
  assert.equal(own.stored('codex').settleMs, 3_600_000);

  const old = await openDialog('codex', 'en', { stockTweaks: { codex: { settleMs: 2_147_484_000 } } });
  assert.equal(old.field('settle').value, '2147484000');
  await old.save();
  assert.match(old.problem(), /3600000/);
  assert.equal(old.stored('codex').settleMs, 2_147_484_000);
});
