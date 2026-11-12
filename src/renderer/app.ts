import { Card } from './card';
import { initSkills } from './skills';
import { applyI18n, L, setLang, TR } from './lang';
import { LANGS, type I18nKey, type Lang } from '../shared/i18n';
import type { AgentInfo, AgentProfile, SwitchboardApi, AppSettings, Layout, SessionInfo, SessionStatus } from '../shared/types';

declare const sb: SwitchboardApi;

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

const board = $('#board');
const emptyEl = $('#empty');
const cards = new Map<string, Card>();
let settings: AppSettings;
let agents: AgentInfo[] = [];
const getAgent = (id: string) => agents.find((a) => a.id === id);
let focusedId: string | null = null;
let maxId: string | null = null;
let filter: 'all' | SessionStatus = 'all';

const LAYOUTS: Layout[] = ['list', 'grid', 'gridAuto'];

/** 网格预设：[列, 行, 说明的翻译 key] */
const GRID_PRESETS: [number, number, I18nKey | ''][] = [
  [2, 2, ''],
  [3, 3, ''],
  [4, 4, 'grid.preset.big'],
  [8, 8, 'grid.preset.big'],
  [1, 3, 'grid.preset.portrait'],
  [2, 4, 'grid.preset.portrait'],
  [4, 2, 'grid.preset.wide'],
  [6, 3, 'grid.preset.wide'],
];
const isGreen = (s: SessionStatus) => s === 'idle' || s === 'done';

// ───────────────────────── 卡片管理 ─────────────────────────

function ensureCard(info: SessionInfo) {
  let card = cards.get(info.id);
  if (card) {
    card.update(info);
    return card;
  }
  card = new Card(info, settings.fontSize, {
    getAgent,
    onFocus: (c) => setFocused(c.info.id),
    onToggleMax: (c) => toggleMax(c.info.id),
    onClose: (c) => closeCard(c),
  });
  cards.set(info.id, card);
  board.append(card.el);
  // 先拿历史输出（之前收到的实时数据都包含在快照里）
  const c = card;
  sb.getBuffer(info.id).then((buf) => {
    if (buf) c.write(buf);
    c.pending = false;
  });
  return card;
}

function removeCard(id: string) {
  const card = cards.get(id);
  if (!card) return;
  card.dispose();
  cards.delete(id);
  if (maxId === id) toggleMax(id);
  if (focusedId === id) focusedId = null;
  refresh();
}

async function closeCard(card: Card) {
  const st = card.info.status;
  if ((st === 'running' || st === 'waiting') && !confirm(L('card.confirmClose', { name: card.info.name }))) return;
  await sb.closeSession(card.info.id);
}

function setFocused(id: string) {
  if (focusedId === id) return;
  cards.get(focusedId ?? '')?.el.classList.remove('focused');
  focusedId = id;
  cards.get(id)?.el.classList.add('focused');
}

function focusCard(id: string) {
  const card = cards.get(id);
  if (!card) return;
  if (maxId && maxId !== id) toggleMax(maxId);
  if (card.el.classList.contains('hidden')) {
    filter = 'all';
    ($('#filter') as HTMLSelectElement).value = 'all';
    refresh();
  }
  card.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  card.focus();
  setFocused(id);
}

function toggleMax(id: string) {
  const card = cards.get(id);
  if (maxId) {
    cards.get(maxId)?.el.classList.remove('max');
    board.classList.remove('has-max');
    const was = maxId;
    maxId = null;
    if (was === id) {
      card?.scheduleFit();
      card?.focus();
      return;
    }
  }
  if (!card) return;
  maxId = id;
  card.el.classList.add('max');
  board.classList.add('has-max');
  card.scheduleFit();
  card.focus();
}

/** 可见卡片的顺序（与界面上看到的一致） */
function visibleOrder(): Card[] {
  return [...cards.values()]
    .filter((c) => !c.el.classList.contains('hidden'))
    .sort((a, b) => Number(a.el.style.order || 0) - Number(b.el.style.order || 0) || a.info.createdAt - b.info.createdAt);
}

// ───────────────────────── 布局 / 刷新 ─────────────────────────

function applyLayout() {
  board.classList.remove('layout-list', 'layout-grid', 'layout-gridAuto');
  board.classList.add(`layout-${settings.layout}`);
  document.querySelectorAll<HTMLButtonElement>('#layout-seg button').forEach((b) => {
    b.classList.toggle('active', b.dataset.layout === settings.layout);
  });
  $('#height-ctl').style.display = settings.layout === 'list' ? '' : 'none';
  $('#grid-ctl').style.display = settings.layout === 'grid' ? '' : 'none';
  ($('#grid-cols') as HTMLInputElement).value = String(settings.gridCols);
  ($('#grid-rows') as HTMLInputElement).value = String(settings.gridRows);
  document.documentElement.style.setProperty('--card-h', `${settings.cardHeight}px`);
  computeGrid();
}

/**
 * 网格尺寸：
 * - grid：用户自定义 列×行，一屏正好放下 列×行 张卡片；卡片更多时上下滚动。
 *   每格大小固定，不随会话数量变化（终端频繁改尺寸会让 TUI 反复重绘）
 * - gridAuto：按会话数量自动取接近正方形的网格，铺满一屏
 */
function computeGrid() {
  if (!settings) return; // 启动时 settings 还没读回来就来了 resize 事件
  const n = Math.max(1, visibleOrder().length);
  const H = board.clientHeight - 20; // padding
  let cols = 1;
  let rows = 1;
  if (settings.layout === 'grid') {
    cols = settings.gridCols;
    rows = settings.gridRows;
  } else if (settings.layout === 'gridAuto') {
    cols = Math.ceil(Math.sqrt(n));
    rows = Math.ceil(n / cols);
  }
  const gap = cols >= 5 || rows >= 5 ? 6 : 10; // 格子多时缝隙小一点
  const rowH = Math.max(100, Math.floor((H - gap * (rows - 1)) / rows));
  const root = document.documentElement.style;
  root.setProperty('--cols', String(cols));
  root.setProperty('--row-h', `${rowH}px`);
  root.setProperty('--gap', `${gap}px`);
}

const clampGrid = (v: number) => Math.min(10, Math.max(1, Math.round(v) || 1));

async function setGrid(cols: number, rows: number) {
  settings.gridCols = clampGrid(cols);
  settings.gridRows = clampGrid(rows);
  settings.layout = 'grid';
  applyLayout();
  await saveSettings({ layout: 'grid', gridCols: settings.gridCols, gridRows: settings.gridRows });
}

async function setFontSize(px: number) {
  settings.fontSize = Math.min(24, Math.max(8, Math.round(px) || 13));
  ($('#font-size') as HTMLInputElement).value = String(settings.fontSize);
  cards.forEach((c) => c.setFontSize(settings.fontSize));
  await saveSettings({ fontSize: settings.fontSize });
}

function refresh() {
  const all = [...cards.values()];
  for (const c of all) {
    const st = c.info.status;
    const show = filter === 'all' || (filter === 'done' ? isGreen(st) : st === filter);
    c.el.classList.toggle('hidden', !show);
    c.el.style.order = settings.pinWaiting && st === 'waiting' ? '-1' : '0';
  }
  visibleOrder().forEach((c, i) => c.setIndex(i + 1));

  const count = (f: (s: SessionStatus) => boolean) => all.filter((c) => f(c.info.status)).length;
  const w = count((s) => s === 'waiting');
  $('#counts .waiting b').textContent = String(w);
  $('#counts .waiting').classList.toggle('has', w > 0);
  $('#counts .running b').textContent = String(count((s) => s === 'running'));
  $('#counts .done b').textContent = String(count(isGreen));
  emptyEl.hidden = cards.size > 0;
  computeGrid();
}

// ───────────────────────── 新建会话 ─────────────────────────

const dlg = $('#new-dialog') as HTMLDialogElement;
const fName = $('#f-name') as HTMLInputElement;
const fCwd = $('#f-cwd') as HTMLInputElement;
const fWt = $('#f-worktree') as HTMLInputElement;
const fArgs = $('#f-args') as HTMLInputElement;
const fErr = $('#f-error');
const fAgent = $('#f-agent') as HTMLSelectElement;
const fAgentHint = $('#f-agent-hint');

function fillAgentSelect(selected?: string) {
  const want = selected ?? fAgent.value ?? settings.lastAgentId;
  fAgent.innerHTML = '';
  for (const a of agents) {
    const o = document.createElement('option');
    o.value = a.id;
    o.textContent = `${a.badge}  ${a.name}${a.available ? '' : L('agent.notInstalled')}`;
    fAgent.append(o);
  }
  fAgent.value = agents.some((a) => a.id === want) ? want : (agents.find((a) => a.available)?.id ?? 'claude');
  updateAgentHint();
}

function updateAgentHint() {
  const a = getAgent(fAgent.value);
  if (!a) {
    fAgentHint.textContent = '';
    return;
  }
  const acc = L(`hint.${a.adapter}`);
  fAgentHint.textContent = a.available
    ? `${a.resolvedPath}　·　${acc}`
    : L('hint.missing', { cmd: a.command }) + (a.installHint ? L('hint.install', { hint: TR(a.installHint) }) : '');
  fAgentHint.style.color = a.available ? '' : 'var(--yellow)';
}
fAgent.onchange = updateAgentHint;
$('#f-agents').onclick = () => openAgentsDialog(fAgent.value);

async function openNewDialog() {
  agents = await sb.listAgents();
  fillAgentSelect(settings.lastAgentId);
  fName.value = '';
  fCwd.value = settings.lastCwd || '';
  fWt.checked = false;
  fArgs.value = '';
  fErr.textContent = '';
  dlg.showModal();
  fName.focus();
}

$('#f-browse').onclick = async () => {
  const dir = await sb.pickDir(fCwd.value);
  if (dir) fCwd.value = dir;
};
$('#f-cancel').onclick = () => dlg.close();
$('#new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  fErr.textContent = '';
  const btn = $('#f-ok') as HTMLButtonElement;
  btn.disabled = true;
  try {
    const r = await sb.createSession({ agentId: fAgent.value, name: fName.value, cwd: fCwd.value, worktree: fWt.checked, extraArgs: fArgs.value });
    if (!r.ok) {
      fErr.textContent = r.error;
      return;
    }
    settings.lastCwd = fCwd.value.trim();
    settings.lastAgentId = fAgent.value;
    dlg.close();
    const card = ensureCard(r.session);
    refresh();
    setTimeout(() => focusCard(card.info.id), 50);
  } finally {
    btn.disabled = false;
  }
});

// ───────────────────────── Agents 对话框 ─────────────────────────

const agentsDlg = $('#agents-dialog') as HTMLDialogElement;
const aList = $('#a-list');
const aForm = $('#a-form') as HTMLFormElement;
const aIn = {
  name: $('#a-name') as HTMLInputElement,
  badge: $('#a-badge') as HTMLInputElement,
  command: $('#a-command') as HTMLInputElement,
  args: $('#a-args') as HTMLInputElement,
  adapter: $('#a-adapter') as HTMLSelectElement,
  regex: $('#a-regex') as HTMLInputElement,
  quiet: $('#a-quiet') as HTMLInputElement,
};
let editing: AgentProfile | null = null;

const NEW_AGENT: AgentProfile = {
  id: '',
  name: '',
  badge: '',
  color: '#8b929e',
  command: '',
  args: '',
  adapter: 'generic',
  waitingRegex: '\\(y/n\\)|\\[y/n\\]|\\? \\(Y/n\\)|allow\\?|approve|continue\\?|press enter',
  quietMs: 3000,
  builtin: false,
};

async function openAgentsDialog(selectId?: string) {
  agents = await sb.listAgents();
  if (!agentsDlg.open) agentsDlg.showModal();
  selectAgent(getAgent(selectId ?? editing?.id ?? '') ?? agents[0]);
}

function renderAgentList() {
  aList.innerHTML = '';
  for (const a of agents) {
    const li = document.createElement('li');
    li.classList.toggle('sel', a.id === editing?.id);
    const b = document.createElement('span');
    b.className = 'badge';
    b.textContent = a.badge;
    b.style.background = a.color;
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = a.name;
    li.append(b, n);
    if (!a.available) {
      const na = document.createElement('span');
      na.className = 'na';
      na.textContent = L('agents.na');
      li.append(na);
    }
    li.onclick = () => selectAgent(a);
    aList.append(li);
  }
}

function selectAgent(a: AgentProfile | undefined) {
  editing = a ? { ...a } : null;
  renderAgentList();
  if (!editing) return;
  const info = getAgent(editing.id);
  aIn.name.value = editing.name;
  aIn.badge.value = editing.badge;
  aIn.command.value = editing.command;
  aIn.args.value = editing.args;
  aIn.adapter.value = editing.adapter;
  aIn.regex.value = editing.waitingRegex;
  aIn.quiet.value = String(editing.quietMs);
  aIn.name.disabled = aIn.badge.disabled = editing.builtin;
  $('#a-activity').style.display = editing.adapter === 'claude-hooks' ? 'none' : '';
  $('#a-delete').style.display = editing.builtin || !info ? 'none' : '';
  $('#a-reset').style.display = editing.builtin ? '' : 'none';
  $('#a-error').textContent = '';
  const st = $('#a-status');
  if (!info) {
    st.className = 'a-status';
    st.textContent = L('agents.status.new');
  } else if (info.available) {
    st.className = 'a-status ok';
    st.textContent = L('agents.status.ok', { path: info.resolvedPath });
  } else {
    st.className = 'a-status missing';
    st.textContent = L('agents.status.missing', { cmd: info.command }) + (info.installHint ? ' — ' + L('hint.install', { hint: TR(info.installHint) }) : '');
  }
}

$('#a-new').onclick = () => selectAgent({ ...NEW_AGENT, name: L('agents.newName') });

aForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!editing) return;
  const err = $('#a-error');
  try {
    if (aIn.regex.value) new RegExp(aIn.regex.value, 'i');
  } catch (ex: any) {
    err.textContent = L('agents.err.regex', { msg: ex.message });
    return;
  }
  if (!aIn.command.value.trim()) {
    err.textContent = L('agents.err.command');
    return;
  }
  const isNew = !editing.id;
  const p: AgentProfile = {
    ...editing,
    name: aIn.name.value.trim() || aIn.command.value.trim(),
    badge: aIn.badge.value.trim(),
    command: aIn.command.value.trim(),
    args: aIn.args.value.trim(),
    waitingRegex: aIn.regex.value,
    quietMs: Number(aIn.quiet.value) || 3000,
  };
  const before = new Set(agents.map((a) => a.id));
  agents = await sb.saveAgent(p);
  selectAgent(isNew ? agents.find((a) => !before.has(a.id)) : getAgent(p.id));
  refreshAgentsEverywhere();
});

$('#a-delete').onclick = async () => {
  if (!editing || editing.builtin || !confirm(L('agents.confirmDelete', { name: editing.name }))) return;
  agents = await sb.deleteAgent(editing.id);
  selectAgent(agents[0]);
  refreshAgentsEverywhere();
};
$('#a-reset').onclick = async () => {
  if (!editing?.builtin) return;
  const id = editing.id;
  agents = await sb.resetAgent(id);
  selectAgent(getAgent(id));
  refreshAgentsEverywhere();
};
$('#a-close').onclick = () => agentsDlg.close();

function refreshAgentsEverywhere() {
  cards.forEach((c) => c.update(c.info));
  if (dlg.open) fillAgentSelect();
}

// ───────────────────────── 顶栏控件 ─────────────────────────

async function saveSettings(patch: Partial<AppSettings>) {
  settings = await sb.setSettings(patch);
}

function bindTopbar() {
  $('#btn-new').onclick = openNewDialog;
  $('#btn-agents').onclick = () => openAgentsDialog();
  const skills = initSkills({
    sessions: () => [...cards.values()].map((c) => c.info),
    restart: (id) => sb.restartSession(id),
    pickDir: () => sb.pickDir(settings.lastCwd),
    addProject: async (dir) => {
      if (!settings.skillProjects.includes(dir)) await saveSettings({ skillProjects: [...settings.skillProjects, dir] });
    },
  });
  $('#btn-skills').onclick = () => skills.open();
  $('#btn-help').onclick = () => ($('#help-dialog') as HTMLDialogElement).showModal();

  document.querySelectorAll<HTMLButtonElement>('#layout-seg button').forEach((b) => {
    b.onclick = () => setLayout(b.dataset.layout as Layout);
  });

  const h = $('#card-height') as HTMLInputElement;
  h.value = String(settings.cardHeight);
  h.oninput = () => document.documentElement.style.setProperty('--card-h', `${h.value}px`);
  h.onchange = () => saveSettings({ cardHeight: Number(h.value) });

  // 自定义网格：列 × 行 + 预设
  const gc = $('#grid-cols') as HTMLInputElement;
  const gr = $('#grid-rows') as HTMLInputElement;
  gc.onchange = gr.onchange = () => setGrid(Number(gc.value), Number(gr.value));
  fillGridPresets();
  const gp = $('#grid-preset') as HTMLSelectElement;
  gp.onchange = () => {
    const [c, r] = gp.value.split('x').map(Number);
    gp.value = '';
    if (c && r) setGrid(c, r);
  };

  // 字号
  const fs = $('#font-size') as HTMLInputElement;
  fs.value = String(settings.fontSize);
  fs.onchange = () => setFontSize(Number(fs.value));

  const f = $('#filter') as HTMLSelectElement;
  f.onchange = () => {
    filter = f.value as typeof filter;
    refresh();
  };
  document.querySelectorAll<HTMLElement>('#counts .count').forEach((el) => {
    el.onclick = () => {
      const v = el.dataset.filter as typeof filter;
      filter = filter === v ? 'all' : v;
      f.value = filter;
      refresh();
    };
  });

  const pin = $('#pin-waiting') as HTMLInputElement;
  pin.checked = settings.pinWaiting;
  pin.onchange = async () => {
    await saveSettings({ pinWaiting: pin.checked });
    refresh();
  };
  const nt = $('#notify') as HTMLInputElement;
  nt.checked = settings.notify;
  nt.onchange = () => saveSettings({ notify: nt.checked });
}

/** 语言下拉框 */
function bindLanguage() {
  const sel = $('#lang') as HTMLSelectElement;
  for (const l of LANGS) {
    const o = document.createElement('option');
    o.value = l.id;
    o.textContent = l.label;
    sel.append(o);
  }
  sel.value = settings.language || 'zh';
  sel.onchange = async () => {
    await saveSettings({ language: sel.value as Lang });
    applyLanguage();
  };
}

/** 按当前设置刷新所有界面文字 */
/** 网格预设下拉框（第一项是标题，选完后复位） */
function fillGridPresets() {
  const gp = $('#grid-preset') as HTMLSelectElement;
  gp.innerHTML = '';
  const head = document.createElement('option');
  head.value = '';
  head.textContent = L('grid.preset');
  gp.append(head);
  for (const [c, r, note] of GRID_PRESETS) {
    const o = document.createElement('option');
    o.value = `${c}x${r}`;
    o.textContent = `${c} × ${r}${note ? '　' + L(note) : ''}`;
    gp.append(o);
  }
  gp.value = '';
}

function applyLanguage() {
  setLang(settings.language || 'zh');
  applyI18n();
  fillGridPresets();
  cards.forEach((c) => c.relabel());
  if (dlg.open) fillAgentSelect();
  if (agentsDlg.open) selectAgent(editing ?? undefined);
}

async function setLayout(layout: Layout) {
  settings.layout = layout;
  applyLayout();
  await saveSettings({ layout });
}

// ───────────────────────── 滚轮 / 快捷键 ─────────────────────────

// 在卡片上：Shift+滚轮 或 在标题栏上滚动 → 滚动整个看板；否则交给终端滚动历史
board.addEventListener(
  'wheel',
  (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest('.card')) return;
    if (e.shiftKey || t.closest('.card-head')) {
      if (maxId) return;
      board.scrollBy({ top: e.deltaY || e.deltaX });
      e.preventDefault();
      e.stopPropagation();
    }
  },
  { capture: true, passive: false },
);

window.addEventListener(
  'keydown',
  (e) => {
    if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return; // 排除 AltGr（Ctrl+Alt）
    if (dlg.open || agentsDlg.open) return;
    const order = visibleOrder();
    let handled = true;
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (digit) {
      const c = order[Number(digit[1]) - 1];
      if (c) focusCard(c.info.id);
    } else {
      switch (e.key.toLowerCase()) {
        case 'n':
          openNewDialog();
          break;
        case 'y': {
          const waiting = order.filter((c) => c.info.status === 'waiting');
          if (waiting.length) {
            const i = waiting.findIndex((c) => c.info.id === focusedId);
            focusCard(waiting[(i + 1) % waiting.length].info.id);
          }
          break;
        }
        case 'm':
          if (focusedId) toggleMax(focusedId);
          break;
        case 'l':
          setLayout(LAYOUTS[(LAYOUTS.indexOf(settings.layout) + 1) % LAYOUTS.length]);
          break;
        default:
          handled = false;
      }
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  { capture: true },
);

window.addEventListener('resize', () => computeGrid());

// ───────────────────────── 启动 ─────────────────────────

async function init() {
  settings = await sb.getSettings();
  agents = await sb.listAgents();
  setLang(settings.language || 'zh');
  applyI18n();
  bindLanguage();
  bindTopbar();
  applyLayout();

  sb.onUpdate((info) => {
    ensureCard(info);
    refresh();
  });
  sb.onRemoved((id) => removeCard(id));
  sb.onData((id, data) => {
    const c = cards.get(id);
    if (c && !c.pending) c.write(data);
  });
  sb.onFocusSession((id) => focusCard(id));

  for (const info of await sb.listSessions()) ensureCard(info);
  refresh();

  // 每秒刷新"已用时间"
  setInterval(() => cards.forEach((c) => c.tick()), 1000);
}

init();
