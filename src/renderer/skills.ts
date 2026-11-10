/**
 * Skills 对话框：已安装（按来源分组）+ 市场（搜索、安装）。
 * 数据全部来自主进程 skills.ts；这里只管渲染和交互。
 */
import { L } from './lang';
import type { I18nKey } from '../shared/i18n';
import type {
  MarketPlugin,
  PluginAction,
  PluginInfo,
  PluginScope,
  SessionInfo,
  SkillInfo,
  SkillsSnapshot,
  SwitchboardApi,
} from '../shared/types';

declare const sb: SwitchboardApi;

export interface SkillsDeps {
  /** 当前所有会话（用来提示哪些 Claude 会话要重启） */
  sessions(): SessionInfo[];
  restart(id: string): Promise<void>;
  pickDir(): Promise<string | null>;
  addProject(dir: string): Promise<void>;
}

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const fmtCount = (n: number) => (n >= 1_000_000 ? (n / 1_000_000).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(n >= 10_000 ? 0 : 1) + 'k' : String(n));

export function initSkills(deps: SkillsDeps) {
  const dlg = $('#skills-dialog') as HTMLDialogElement;
  const search = $('#sk-search') as HTMLInputElement;
  const list = $('#sk-list');
  const marketList = $('#sk-market-list');
  const status = $('#sk-status');
  const scopeSel = $('#sk-scope') as HTMLSelectElement;
  const projectSel = $('#sk-project') as HTMLSelectElement;
  const viewDlg = $('#skill-view') as HTMLDialogElement;

  let tab: 'installed' | 'market' = 'installed';
  let snap: SkillsSnapshot | null = null;
  let market: MarketPlugin[] | null = null;
  let marketError = '';
  let busy = false;
  /** 有过改动，提示重启 */
  let dirty = false;
  let viewingFile = '';

  // ───────── 状态栏 ─────────
  function setStatus(text: string, kind: '' | 'ok' | 'err' | 'busy' = '') {
    status.textContent = text;
    status.className = kind;
  }

  function claudeSessions() {
    return deps.sessions().filter((s) => s.agentId === 'claude' && s.status !== 'exited');
  }

  function refreshRestartHint() {
    const n = dirty ? claudeSessions().length : 0;
    const box = $('#sk-restart');
    box.hidden = n === 0;
    if (n) $('#sk-restart-text').textContent = L('skills.restartHint', { n });
  }

  $('#sk-restart-all').onclick = async () => {
    const list = claudeSessions();
    if (!list.length || !confirm(L('skills.confirmRestart', { n: list.length }))) return;
    for (const s of list) await deps.restart(s.id);
    dirty = false;
    refreshRestartHint();
  };

  // ───────── 打开 / 切页 ─────────
  async function open() {
    if (!dlg.open) dlg.showModal();
    showTab(tab);
    await rescan();
    search.focus();
  }

  function showTab(t: 'installed' | 'market') {
    tab = t;
    $('#sk-tabs')
      .querySelectorAll('button')
      .forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
    $('#sk-installed').hidden = t !== 'installed';
    $('#sk-market').hidden = t !== 'market';
    if (t === 'market' && !market && !marketError) loadMarket(false);
    else if (t === 'market') renderMarket();
  }

  $('#sk-tabs').onclick = (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (b?.dataset.tab) showTab(b.dataset.tab as 'installed' | 'market');
  };
  $('#sk-close').onclick = () => dlg.close();
  $('#sk-refresh').onclick = () => (tab === 'installed' ? rescan() : loadMarket(true));
  search.oninput = () => {
    marketPage = 0;
    tab === 'installed' ? renderInstalled() : renderMarket();
  };
  $('#sk-add-project').onclick = async () => {
    const dir = await deps.pickDir();
    if (!dir) return;
    await deps.addProject(dir);
    await rescan();
  };

  async function rescan() {
    snap = await sb.skillsScan();
    const cli = $('#sk-cli');
    if (snap.claudePath) {
      cli.textContent = L('skills.cli', { path: snap.claudePath }) + (snap.marketplaces.length ? '   ·   ' + L('skills.marketplaces', { list: snap.marketplaces.map((m) => `${m.name} (${m.source})`).join(', ') }) : '');
      cli.style.color = '';
    } else {
      cli.textContent = L('skills.noClaude');
      cli.style.color = 'var(--yellow)';
    }
    fillProjects();
    renderInstalled();
    if (market) market = market.map((p) => ({ ...p, installed: snap!.plugins.some((i) => i.id === p.id) }));
    if (tab === 'market') renderMarket();
    refreshRestartHint();
  }

  function fillProjects() {
    const cur = projectSel.value;
    projectSel.innerHTML = '';
    for (const p of snap?.projects ?? []) {
      const o = el('option', '', p);
      o.value = p;
      projectSel.append(o);
    }
    if (cur && [...projectSel.options].some((o) => o.value === cur)) projectSel.value = cur;
    $('#sk-project-ctl').hidden = scopeSel.value === 'user';
  }
  scopeSel.onchange = () => ($('#sk-project-ctl').hidden = scopeSel.value === 'user');

  const matches = (q: string, ...fields: (string | undefined)[]) => !q || fields.some((f) => f?.toLowerCase().includes(q));

  // ───────── 已安装 ─────────
  function renderInstalled() {
    list.innerHTML = '';
    if (!snap) return;
    const q = search.value.trim().toLowerCase();
    const bySource = (src: SkillInfo['source']) => snap!.skills.filter((s) => s.source === src);
    let total = 0;

    const addGroup = (title: string, meta: string, rows: SkillInfo[], extras?: (g: HTMLElement) => void, emptyText?: string) => {
      const visible = rows.filter((s) => matches(q, s.name, s.description));
      const headerHit = q && matches(q, title, meta);
      if (!visible.length && !headerHit && !(emptyText && !q)) return;
      const g = el('div', 'sk-group');
      g.append(el('span', 'g-title', title));
      const m = el('span', 'g-meta', meta);
      m.title = meta;
      g.append(m);
      extras?.(g);
      list.append(g);
      for (const s of visible) list.append(skillRow(s));
      if (!visible.length && emptyText) list.append(el('div', 'sk-empty', emptyText));
      total += visible.length;
    };

    // 项目
    for (const p of snap.projects) {
      const rows = bySource('project').filter((s) => s.projectPath === p);
      if (rows.length) addGroup(L('skills.group.project'), p, rows);
    }
    // 个人
    const user = bySource('user');
    if (user.length) addGroup(L('skills.group.user'), '~/.claude/skills', user);
    // 插件
    for (const pl of snap.plugins) {
      const rows = bySource('plugin').filter((s) => s.pluginId === pl.id);
      addGroup(`${pl.name}`, pluginMeta(pl), rows, (g) => pluginHeaderExtras(g, pl), L('skills.emptyGroup'));
    }
    // 同步 / codex
    const synced = bySource('synced');
    if (synced.length) addGroup(L('skills.group.synced'), '~/.claude/skills/synced', synced);
    const codex = bySource('codex');
    if (codex.length) addGroup(L('skills.group.codex'), '~/.agents/skills · ~/.codex/skills · ./.agents/skills', codex);

    if (!list.children.length) list.append(el('div', 'sk-empty', L('skills.empty')));
    void total;
  }

  function pluginMeta(pl: PluginInfo) {
    const c = pl.components;
    const parts = [
      `v${pl.version || '?'}`,
      pl.marketplace,
      L(`skills.plugin.scope.${pl.scope}` as I18nKey) + (pl.projectPath ? ` ${pl.projectPath}` : ''),
      L('skills.plugin.components', { skills: c.skills, commands: c.commands, agents: c.agents }) + (c.hooks ? ' · ' + L('skills.plugin.hooks') : '') + (c.mcp ? ' · ' + L('skills.plugin.mcp') : ''),
    ];
    return parts.join('   ·   ');
  }

  function pluginHeaderExtras(g: HTMLElement, pl: PluginInfo) {
    const title = g.querySelector('.g-title')!;
    const st = el('span', 'tag ' + (pl.enabled ? 'ok' : 'off'), L(pl.enabled ? 'skills.plugin.enabled' : 'skills.plugin.disabled'));
    title.after(st);
    if (pl.updateAvailable) st.after(el('span', 'tag hot', L('skills.plugin.updateTo', { v: pl.latestVersion || '?' })));
    const acts = el('div', 'g-actions');
    const can = !!snap?.claudePath;
    const btn = (label: string, action: PluginAction, hot = false) => {
      const b = el('button', hot ? 'hot' : '', label);
      b.disabled = !can || busy;
      b.onclick = () => runAction(action, pl.id, pl.name, pl.scope, pl.projectPath);
      return b;
    };
    acts.append(btn(L(pl.enabled ? 'skills.plugin.disable' : 'skills.plugin.enable'), pl.enabled ? 'disable' : 'enable'));
    acts.append(btn(L('skills.plugin.update'), 'update', pl.updateAvailable));
    acts.append(btn(L('skills.plugin.uninstall'), 'uninstall'));
    if (pl.homepage) {
      const a = el('a', '', L('skills.plugin.homepage'));
      a.href = pl.homepage;
      a.target = '_blank';
      acts.append(a);
    }
    const folder = el('button', '', L('skills.folder'));
    folder.onclick = () => sb.showInFolder(pl.installPath);
    acts.append(folder);
    g.append(acts);
  }

  function skillRow(s: SkillInfo) {
    const row = el('div', 'sk-row' + (s.disabled ? ' off' : ''));
    const name = el('div', 'r-name', s.name);
    if (s.disabled) name.append(el('span', 'tag off', L('skills.tag.off')));
    if (s.modelInvocation === false) name.append(el('span', 'tag', L('skills.tag.manual')));
    else if (s.userInvocable) name.append(el('span', 'tag', L('skills.tag.invocable')));
    if (s.codexSynced) name.append(el('span', 'tag ok', L('skills.codex.synced')));
    const desc = el('div', 'r-desc', s.description || '—');
    desc.title = s.description;
    desc.onclick = () => desc.classList.toggle('open');
    const acts = el('div', 'r-actions');
    const view = el('button', '', L('skills.view'));
    view.onclick = () => openView(s);
    const folder = el('button', '', L('skills.folder'));
    folder.onclick = () => sb.showInFolder(s.file);
    acts.append(view, folder);
    if (s.source !== 'codex') {
      const cx = el('button', '', L(s.codexSynced ? 'skills.codex.resync' : 'skills.codex.copy'));
      cx.title = L(s.codexSynced ? 'skills.codex.resync.title' : 'skills.codex.copy.title');
      cx.onclick = () => copyToCodex(s);
      acts.append(cx);
    }
    row.append(name, desc, acts);
    return row;
  }

  async function copyToCodex(s: SkillInfo) {
    if (busy) return;
    if (s.codexSynced && !confirm(L('skills.codex.confirmResync', { name: s.name }))) return;
    setBusy(true);
    const r = await sb.copyToCodex(s.file);
    setBusy(false);
    setStatus(r.ok ? L('skills.codex.done', { path: r.output }) : L('skills.codex.failed', { msg: r.output }), r.ok ? 'ok' : 'err');
    await rescan();
  }

  // ───────── 查看 SKILL.md ─────────
  async function openView(s: SkillInfo) {
    viewingFile = s.file;
    $('#sv-title').textContent = s.name;
    $('#sv-path').textContent = s.file;
    $('#sv-body').textContent = '…';
    viewDlg.showModal();
    $('#sv-body').textContent = await sb.readSkill(s.file);
  }
  $('#sv-close').onclick = () => viewDlg.close();
  $('#sv-folder').onclick = () => viewingFile && sb.showInFolder(viewingFile);

  // ───────── 市场 ─────────
  async function loadMarket(refresh: boolean) {
    marketError = '';
    market = null;
    marketList.innerHTML = '';
    marketList.append(el('div', 'sk-empty', L('skills.market.loading')));
    $('#sk-market-count').textContent = '';
    const r = await sb.skillsMarket(refresh);
    if (r.error) marketError = r.error;
    else market = r.list;
    renderMarket();
  }

  $('#sk-market-refresh').onclick = async () => {
    if (busy) return;
    setBusy(true);
    setStatus(L('skills.marketRefresh').replace(/^↻\s*/, '') + '…', 'busy');
    const r = await sb.skillsMarketUpdate();
    setBusy(false);
    setStatus(r.ok ? L('skills.market.updated') : r.output, r.ok ? 'ok' : 'err');
    await loadMarket(true);
    await rescan();
  };

  // 市场约 4000 条，分页渲染
  const PAGE_SIZE = 100;
  let marketPage = 0;
  const pager = $('#sk-pager');
  const prevBtn = $('#sk-prev') as HTMLButtonElement;
  const nextBtn = $('#sk-next') as HTMLButtonElement;
  const gotoPage = (p: number) => {
    marketPage = p;
    renderMarket();
    marketList.scrollTop = 0;
  };
  prevBtn.onclick = () => gotoPage(marketPage - 1);
  nextBtn.onclick = () => gotoPage(marketPage + 1);

  function renderMarket() {
    marketList.innerHTML = '';
    const count = $('#sk-market-count');
    count.textContent = '';
    pager.hidden = true;
    if (marketError) {
      marketList.append(el('div', 'sk-empty', L('skills.market.error', { msg: marketError })));
      return;
    }
    if (!market) {
      marketList.append(el('div', 'sk-empty', L('skills.market.loading')));
      return;
    }
    const q = search.value.trim().toLowerCase();
    const hits = market.filter((p) => matches(q, p.name, p.description, p.category, p.author));
    if (!hits.length) {
      marketList.append(el('div', 'sk-empty', L('skills.empty')));
      return;
    }
    const pages = Math.ceil(hits.length / PAGE_SIZE);
    marketPage = Math.min(Math.max(0, marketPage), pages - 1);
    const from = marketPage * PAGE_SIZE;
    const shown = hits.slice(from, from + PAGE_SIZE);
    count.textContent = L('skills.market.count', { from: from + 1, to: from + shown.length, total: hits.length });
    pager.hidden = pages <= 1;
    $('#sk-page').textContent = L('skills.market.page', { p: marketPage + 1, n: pages });
    prevBtn.disabled = marketPage === 0;
    nextBtn.disabled = marketPage >= pages - 1;
    for (const p of shown) marketList.append(marketRow(p));
    // 列表底部也放一组翻页，翻到底不用再滚回顶上
    if (pages > 1) {
      const foot = el('div', 'sk-empty');
      const b1 = el('button', '', '‹ ' + L('skills.market.prev'));
      b1.disabled = marketPage === 0;
      b1.onclick = () => gotoPage(marketPage - 1);
      const b2 = el('button', '', L('skills.market.next') + ' ›');
      b2.disabled = marketPage >= pages - 1;
      b2.onclick = () => gotoPage(marketPage + 1);
      foot.append(b1, el('span', 'muted', '  ' + L('skills.market.page', { p: marketPage + 1, n: pages }) + '  '), b2);
      marketList.append(foot);
    }
  }

  function marketRow(p: MarketPlugin) {
    const row = el('div', 'sk-row');
    const name = el('div', 'r-name', p.name);
    if (p.category) name.append(el('span', 'tag', p.category));
    const meta = el('div', 'r-meta');
    [p.marketplace, p.author, L('skills.market.installs', { n: fmtCount(p.installCount) })].filter(Boolean).forEach((t, i) => {
      if (i) meta.append(' · ');
      meta.append(el('span', 'nowrap', t)); // 每段不内部换行，避免 "1.3M" 被拆开
    });
    name.append(meta);
    const desc = el('div', 'r-desc', p.description || '—');
    desc.title = p.description;
    desc.onclick = () => desc.classList.toggle('open');
    const acts = el('div', 'r-actions');
    if (p.homepage) {
      const a = el('a', '', L('skills.plugin.homepage'));
      a.href = p.homepage;
      a.target = '_blank';
      a.className = 'muted';
      a.style.fontSize = '11px';
      acts.append(a);
    }
    if (p.installed) acts.append(el('span', 'tag ok', L('skills.market.installed')));
    else {
      const b = el('button', 'primary', L('skills.market.install'));
      b.disabled = !snap?.claudePath || busy;
      b.onclick = () => {
        const scope = scopeSel.value as PluginScope;
        const project = scope === 'user' ? undefined : projectSel.value;
        if (scope !== 'user' && !project) return setStatus(L('skills.market.needProject'), 'err');
        runAction('install', p.id, p.name, scope, project);
      };
      acts.append(b);
    }
    row.append(name, desc, acts);
    return row;
  }

  // ───────── 执行动作 ─────────
  function setBusy(b: boolean) {
    busy = b;
    dlg.querySelectorAll<HTMLButtonElement>('.sk-group button, .sk-row button, #sk-market-refresh').forEach((x) => (x.disabled = b || !snap?.claudePath));
  }

  async function runAction(action: PluginAction, id: string, name: string, scope: PluginScope, projectPath?: string, acceptSha?: string) {
    if (busy) return;
    if (action === 'uninstall' && !acceptSha && !confirm(L('skills.confirmUninstall', { name }))) return;
    const label = L(`skills.action.${action}` as I18nKey);
    setBusy(true);
    setStatus(L('skills.busy', { action: label, name }), 'busy');
    const r = await sb.pluginAction(action, id, { scope, projectPath, acceptSha });
    setBusy(false);
    if (r.needsConfirm) {
      if (confirm(L('skills.confirmCommand', { name, cmd: r.needsConfirm.command }))) {
        return runAction(action, id, name, scope, projectPath, r.needsConfirm.sha256);
      }
      setStatus('', '');
      return;
    }
    if (r.ok) {
      setStatus(L('skills.done', { action: label, name }) + (r.output && r.output !== 'OK' ? '\n' + r.output : ''), 'ok');
      dirty = true;
    } else {
      setStatus(L('skills.failed', { action: label, name, msg: r.output }), 'err');
    }
    await rescan();
  }

  return { open };
}
