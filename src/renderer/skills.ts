/**
 * Skills / Plugins 对话框，三个页签：
 *   skills  — 本机所有 skill（按来源分组，可按来源 / 插件筛选），查看、→ Codex
 *   plugins — 已安装插件：启用 / 禁用 / 更新 / 卸载
 *   market  — 插件市场：搜索、分页、安装
 * 顶栏一个按钮（📚 Skills）打开，记住上次停在哪个页签。
 * 数据全部来自主进程 skills.ts；这里只管渲染和交互。
 */
import { L } from './lang';
import type { I18nKey } from '../shared/i18n';
import type {
  MarketPlugin,
  PluginAction,
  PluginHost,
  PluginInfo,
  PluginScope,
  SessionInfo,
  SkillInfo,
  SkillSource,
  SkillsSnapshot,
  SwitchboardApi,
} from '../shared/types';

declare const sb: SwitchboardApi;

export type SkillsTab = 'skills' | 'plugins' | 'market';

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
const TABS: SkillsTab[] = ['skills', 'plugins', 'market'];
const HOST_NAME: Record<PluginHost, string> = { claude: 'Claude', codex: 'Codex' };
/** Claude 的官方市场；Codex 认同一套格式，可以直接加进去 */
const OFFICIAL_MARKET = { name: 'claude-plugins-official', source: 'anthropics/claude-plugins-official' };
/** 同一个插件 id 可能在 claude 和 codex 下各装一份，界面上用 host:id 区分 */
const pluginKey = (host: PluginHost, id: string) => `${host}:${id}`;

export function initSkills(deps: SkillsDeps) {
  const dlg = $('#skills-dialog') as HTMLDialogElement;
  const search = $('#sk-search') as HTMLInputElement;
  const list = $('#sk-list');
  const pluginList = $('#sk-plugin-list');
  const marketList = $('#sk-market-list');
  const status = $('#sk-status');
  const scopeSel = $('#sk-scope') as HTMLSelectElement;
  const projectSel = $('#sk-project') as HTMLSelectElement;
  const sourceSel = $('#sk-source') as HTMLSelectElement;
  const hostSel = $('#sk-host') as HTMLSelectElement;
  const pluginScopeSel = $('#sk-plugin-scope') as HTMLSelectElement;
  pluginScopeSel.onchange = () => renderPlugins();
  const viewDlg = $('#skill-view') as HTMLDialogElement;

  let tab: SkillsTab = 'skills';
  let snap: SkillsSnapshot | null = null;
  let market: MarketPlugin[] | null = null;
  let marketError = '';
  let busy = false;
  /** 市场页当前看的是哪个 CLI 的市场；第一次扫描后按装了哪个 CLI 决定默认值 */
  let host: PluginHost = 'claude';
  let hostChosen = false;
  /** 当前 host 已配置的市场名 */
  let marketNames: string[] = [];
  /** 哪个 CLI 的插件有过改动，提示重启它的会话 */
  const dirty = new Set<PluginHost>();
  let viewingFile = '';
  /** skills 页：只看某个插件的 skill（从插件页跳过来时设置），值是 pluginKey */
  let pluginFilter = '';
  /** plugins 页：渲染后高亮并滚到这个插件（从 skills 页跳过来时设置），值是 pluginKey */
  let highlightPlugin = '';

  // ───────── 状态栏 ─────────
  function setStatus(text: string, kind: '' | 'ok' | 'err' | 'busy' = '') {
    status.textContent = text;
    status.className = kind;
  }

  const cliPath = (h: PluginHost) => (h === 'codex' ? snap?.codexPath : snap?.claudePath) ?? '';

  /** 改动过的 CLI 对应的、还活着的会话（内置 agent 的 id 就是 claude / codex） */
  function staleSessions() {
    return deps.sessions().filter((s) => dirty.has(s.agentId as PluginHost) && s.status !== 'exited');
  }
  const dirtyNames = () => [...dirty].map((h) => HOST_NAME[h]).join(' / ');

  function refreshRestartHint() {
    const n = staleSessions().length;
    const box = $('#sk-restart');
    box.hidden = n === 0;
    if (n) $('#sk-restart-text').textContent = L('skills.restartHint', { n, who: dirtyNames() });
  }

  $('#sk-restart-all').onclick = async () => {
    const list = staleSessions();
    if (!list.length || !confirm(L('skills.confirmRestart', { n: list.length, who: dirtyNames() }))) return;
    for (const s of list) await deps.restart(s.id);
    dirty.clear();
    refreshRestartHint();
  };

  // ───────── 打开 / 切页 ─────────
  async function open(t?: SkillsTab) {
    // 从顶栏进来：清掉上次留下的插件筛选，别让人以为 skill 少了
    pluginFilter = '';
    if (t) tab = t;
    if (!dlg.open) dlg.showModal();
    showTab(tab);
    await rescan();
    search.focus();
  }

  function showTab(t: SkillsTab) {
    tab = t;
    $('#sk-tabs')
      .querySelectorAll('button')
      .forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
    for (const x of TABS) $(`#sk-${x}`).hidden = x !== t;
    if (t === 'market') {
      if (!market && !marketError) loadMarket(false);
      else renderMarket();
    } else render();
  }

  /** 从某一行跳到另一个页签：搜索框是共用的，先清掉，否则目标行可能被上一页的搜索词滤掉 */
  function jumpTo(t: SkillsTab) {
    search.value = '';
    marketPage = 0;
    showTab(t);
  }

  /** 重画当前页签 */
  function render() {
    if (tab === 'skills') renderSkills();
    else if (tab === 'plugins') renderPlugins();
    else renderMarket();
  }

  $('#sk-tabs').onclick = (e) => {
    const b = (e.target as HTMLElement).closest('button');
    const t = b?.dataset.tab as SkillsTab | undefined;
    if (t && TABS.includes(t)) showTab(t);
  };
  $('#sk-close').onclick = () => dlg.close();
  $('#sk-refresh').onclick = () => (tab === 'market' ? loadMarket(true) : rescan());
  search.oninput = () => {
    marketPage = 0;
    render();
  };
  $('#sk-add-project').onclick = async () => {
    const dir = await deps.pickDir();
    if (!dir) return;
    await deps.addProject(dir);
    await rescan();
  };
  $('#sk-go-market').onclick = () => showTab('market');
  sourceSel.onchange = () => {
    if (sourceSel.value !== 'plugin') pluginFilter = '';
    renderSkills();
  };
  $('#sk-plugin-filter-clear').onclick = () => {
    pluginFilter = '';
    sourceSel.value = 'all';
    renderSkills();
  };

  async function rescan() {
    snap = await sb.skillsScan();
    const found = (['claude', 'codex'] as PluginHost[]).filter((h) => cliPath(h));
    const cliText = found.length ? found.map((h) => L('skills.cli', { name: h, path: cliPath(h) })).join('   ·   ') : L('skills.noCli');
    for (const id of ['#sk-cli', '#sk-cli2']) {
      const cli = $(id);
      cli.textContent = cliText;
      cli.title = cliText;
      cli.style.color = found.length ? '' : 'var(--yellow)';
    }
    // 只装了 codex 的机器：市场默认看 Codex 的
    if (!hostChosen && found.length) {
      hostChosen = true;
      if (!snap.claudePath && snap.codexPath) setHost('codex');
    }
    fillProjects();
    if (market) market = market.map((p) => ({ ...p, installed: !!pluginByKey(pluginKey(p.host, p.id)) }));
    render();
    refreshRestartHint();
  }

  /** 切换市场页的目标 CLI：两边的市场各管各的，要重新读 */
  function setHost(h: PluginHost) {
    host = h;
    hostChosen = true;
    hostSel.value = h;
    market = null;
    marketError = '';
    marketNames = [];
    marketPage = 0;
    syncMarketToolbar();
    if (tab === 'market') loadMarket(false);
  }
  hostSel.onchange = () => setHost(hostSel.value as PluginHost);

  function syncMarketToolbar() {
    // Codex 的插件只有全局一种装法
    $('#sk-scope-ctl').hidden = host === 'codex';
    $('#sk-project-ctl').hidden = host === 'codex' || scopeSel.value === 'user';
    // Codex 还没加 Claude 官方市场：给个一键添加
    $('#sk-add-official').hidden = !(host === 'codex' && !!cliPath('codex') && !!market && !marketNames.includes(OFFICIAL_MARKET.name));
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
    syncMarketToolbar();
  }
  scopeSel.onchange = () => syncMarketToolbar();

  const matches = (q: string, ...fields: (string | undefined)[]) => !q || fields.some((f) => f?.toLowerCase().includes(q));
  const pluginByKey = (key: string) => snap?.plugins.find((p) => pluginKey(p.host, p.id) === key);
  const skillPluginKey = (s: SkillInfo) => (s.pluginId ? pluginKey(s.pluginHost ?? 'claude', s.pluginId) : '');

  // ───────── Skills 页 ─────────
  function renderSkills() {
    list.innerHTML = '';
    if (!snap) return;
    const q = search.value.trim().toLowerCase();
    // 筛选的插件已经被卸载：取消筛选，别留一个空列表
    if (pluginFilter && !pluginByKey(pluginFilter)) {
      pluginFilter = '';
      sourceSel.value = 'all';
    }
    // 插件筛选小标签
    const chip = $('#sk-plugin-filter');
    chip.hidden = !pluginFilter;
    if (pluginFilter) {
      const pl = pluginByKey(pluginFilter);
      $('#sk-plugin-filter-text').textContent = L('skills.filter.plugin', { name: pl ? `${pl.name} · ${HOST_NAME[pl.host]}` : pluginFilter });
      sourceSel.value = 'plugin';
    }
    const src = sourceSel.value as SkillSource | 'all';
    const want = (s: SkillSource) => src === 'all' || src === s;

    const bySource = (s: SkillSource) => snap!.skills.filter((x) => x.source === s);
    const addGroup = (title: string, meta: string, rows: SkillInfo[]) => {
      const visible = rows.filter((s) => matches(q, s.name, s.description, s.pluginId));
      if (!visible.length) return;
      const g = el('div', 'sk-group');
      g.append(el('span', 'g-title', title));
      const m = el('span', 'g-meta', meta);
      m.title = meta;
      g.append(m);
      g.append(el('span', 'g-count', String(visible.length)));
      list.append(g);
      for (const s of visible) list.append(skillRow(s));
    };

    if (want('project')) for (const p of snap.projects) addGroup(L('skills.group.project'), p, bySource('project').filter((s) => s.projectPath === p));
    if (want('user')) addGroup(L('skills.group.user'), '~/.claude/skills', bySource('user'));
    if (want('plugin')) {
      const rows = bySource('plugin').filter((s) => !pluginFilter || skillPluginKey(s) === pluginFilter);
      addGroup(L('skills.group.plugin'), '~/.claude/plugins/cache · ~/.codex/plugins/cache', rows);
    }
    if (want('synced')) addGroup(L('skills.group.synced'), '~/.claude/skills/synced', bySource('synced'));
    if (want('codex')) addGroup(L('skills.group.codex'), '~/.agents/skills · ~/.codex/skills · ./.agents/skills', bySource('codex'));

    if (!list.children.length) list.append(el('div', 'sk-empty', L('skills.empty')));
  }

  function skillRow(s: SkillInfo) {
    const row = el('div', 'sk-row' + (s.disabled ? ' off' : ''));
    const name = el('div', 'r-name', s.name);
    if (s.disabled) name.append(el('span', 'tag off', L('skills.tag.off')));
    if (s.modelInvocation === false) name.append(el('span', 'tag', L('skills.tag.manual')));
    else if (s.userInvocable) name.append(el('span', 'tag', L('skills.tag.invocable')));
    if (s.codexSynced) name.append(el('span', 'tag ok', L('skills.codex.synced')));
    if (s.source === 'plugin' && s.pluginId) {
      // 来源插件：点一下跳到插件页
      const key = skillPluginKey(s);
      const pl = pluginByKey(key);
      const t = el('span', 'tag link', '🧩 ' + (pl?.name ?? s.pluginId) + (s.pluginHost === 'codex' ? ' · Codex' : ''));
      t.title = L('skills.tag.plugin.title');
      t.onclick = () => {
        highlightPlugin = key;
        jumpTo('plugins');
      };
      name.append(t);
    }
    const desc = el('div', 'r-desc', s.description || '—');
    desc.title = s.description;
    desc.onclick = () => desc.classList.toggle('open');
    const acts = el('div', 'r-actions');
    const view = el('button', '', L('skills.view'));
    view.onclick = () => openView(s);
    const folder = el('button', '', L('skills.folder'));
    folder.onclick = () => sb.showInFolder(s.file);
    acts.append(view, folder);
    // 已经在 Codex 那边的（Codex 的 skill 目录、Codex 装的插件）不用再复制
    if (s.source !== 'codex' && s.pluginHost !== 'codex') {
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

  // ───────── Plugins 页 ─────────
  function renderPlugins() {
    pluginList.innerHTML = '';
    const count = $('#sk-plugin-count');
    count.textContent = '';
    if (!snap) return;
    const mk = snap.marketplaces.length ? L('skills.marketplaces', { list: snap.marketplaces.map((m) => `${m.name} (${m.source})`).join(', ') }) : '';
    if (!snap.plugins.length) {
      count.textContent = mk;
      pluginList.append(el('div', 'sk-empty', L('skills.plugins.empty')));
      return;
    }
    const updates = snap.plugins.filter((p) => p.updateAvailable).length;
    count.textContent = L('skills.plugins.count', { n: snap.plugins.length, u: updates }) + (mk ? '   ·   ' + mk : '');
    count.title = count.textContent;

    const q = search.value.trim().toLowerCase();
    // 从别的页签跳过来看某个插件：作用域筛选别把它挡住
    if (highlightPlugin && pluginScopeSel.value !== 'all' && pluginByKey(highlightPlugin)?.scope !== pluginScopeSel.value) pluginScopeSel.value = 'all';
    const scope = pluginScopeSel.value;
    // 有更新的排前面，其余按名字
    const rows = snap.plugins
      .filter((p) => scope === 'all' || p.scope === scope)
      .filter((p) => matches(q, p.name, p.description, p.marketplace, p.id, p.host))
      .sort((a, b) => Number(b.updateAvailable) - Number(a.updateAvailable) || a.name.localeCompare(b.name));
    if (!rows.length) {
      pluginList.append(el('div', 'sk-empty', L('skills.empty')));
      return;
    }
    let hl: HTMLElement | null = null;
    for (const p of rows) {
      const r = pluginRow(p);
      if (pluginKey(p.host, p.id) === highlightPlugin) hl = r;
      pluginList.append(r);
    }
    if (hl) {
      const target = hl;
      target.classList.add('hl');
      target.scrollIntoView({ block: 'center' });
      setTimeout(() => target.classList.remove('hl'), 2500);
    }
    highlightPlugin = '';
  }

  function pluginRow(pl: PluginInfo) {
    const row = el('div', 'sk-row pl');
    const can = !!cliPath(pl.host);
    const c = pl.components;

    // 左：名字 + 哪个 CLI 的 + 状态 + 版本 / 市场 / 作用域
    const name = el('div', 'r-name', pl.name);
    name.append(el('span', 'tag host-' + pl.host, HOST_NAME[pl.host]));
    name.append(el('span', 'tag ' + (pl.enabled ? 'ok' : 'off'), L(pl.enabled ? 'skills.plugin.enabled' : 'skills.plugin.disabled')));
    if (pl.updateAvailable) name.append(el('span', 'tag hot', L('skills.plugin.updateTo', { v: pl.latestVersion || '?' })));
    const meta = el('div', 'r-meta');
    meta.append(el('span', 'nowrap', `v${pl.version || '?'}`), ' · ', el('span', 'nowrap', pl.marketplace));
    // 作用域单独一行，项目路径太长就省略号（悬停看全）
    const scope = el('div', 'r-meta ellipsis', L(`skills.plugin.scope.${pl.scope}` as I18nKey) + (pl.projectPath ? ` · ${pl.projectPath}` : ''));
    scope.title = scope.textContent ?? '';
    name.append(meta, scope);

    // 中：描述 + 组件
    const mid = el('div', 'r-mid');
    const desc = el('div', 'r-desc', pl.description || '—');
    desc.title = pl.description;
    desc.onclick = () => desc.classList.toggle('open');
    const comps = el('div', 'r-comps');
    if (c.skills) {
      // 点 "N skills" 跳到 skills 页并只看这个插件
      const a = el('span', 'link', L('skills.plugin.nSkills', { n: c.skills }));
      a.title = L('skills.plugin.nSkills.title');
      a.onclick = () => {
        pluginFilter = pluginKey(pl.host, pl.id);
        sourceSel.value = 'plugin';
        jumpTo('skills');
      };
      comps.append(a);
    } else comps.append(el('span', 'muted', L('skills.plugin.nSkills', { n: 0 })));
    const extra = [
      c.commands ? L('skills.plugin.nCommands', { n: c.commands }) : '',
      c.agents ? L('skills.plugin.nAgents', { n: c.agents }) : '',
      c.hooks ? L('skills.plugin.hooks') : '',
      c.mcp ? L('skills.plugin.mcp') : '',
    ].filter(Boolean);
    for (const t of extra) comps.append(' · ', el('span', 'muted', t));
    mid.append(desc, comps);

    // 右：动作
    const acts = el('div', 'r-actions');
    const btn = (label: string, action: PluginAction, hot = false) => {
      const b = el('button', hot ? 'hot' : '', label);
      b.dataset.cli = pl.host;
      b.disabled = !can || busy;
      b.onclick = () => runAction(action, pl.host, pl.id, pl.name, pl.scope, pl.projectPath);
      return b;
    };
    // codex CLI 没有启用 / 禁用的子命令（在 codex 里用 /plugins 切）
    if (pl.host === 'claude') acts.append(btn(L(pl.enabled ? 'skills.plugin.disable' : 'skills.plugin.enable'), pl.enabled ? 'disable' : 'enable'));
    acts.append(btn(L('skills.plugin.update'), 'update', pl.updateAvailable));
    acts.append(btn(L('skills.plugin.uninstall'), 'uninstall'));
    if (pl.homepage) {
      const a = el('a', 'muted', L('skills.plugin.homepage'));
      a.href = pl.homepage;
      a.target = '_blank';
      acts.append(a);
    }
    const folder = el('button', '', L('skills.folder'));
    folder.onclick = () => sb.showInFolder(pl.installPath);
    acts.append(folder);

    row.append(name, mid, acts);
    return row;
  }

  // ───────── 市场 ─────────
  async function loadMarket(refresh: boolean) {
    marketError = '';
    market = null;
    marketList.innerHTML = '';
    marketList.append(el('div', 'sk-empty', L('skills.market.loading')));
    $('#sk-market-count').textContent = '';
    const h = host;
    const r = await sb.skillsMarket(h, refresh);
    if (h !== host) return; // 等的时候切到另一个 CLI 了，这份结果作废
    if (r.error) marketError = r.error;
    else market = r.list;
    marketNames = r.marketplaces;
    syncMarketToolbar();
    renderMarket();
  }

  $('#sk-market-refresh').onclick = async () => {
    if (busy) return;
    setBusy(true);
    setStatus(L('skills.marketRefresh').replace(/^↻\s*/, '') + '…', 'busy');
    const r = await sb.skillsMarketUpdate(host);
    setBusy(false);
    setStatus(r.ok ? L('skills.market.updated') : r.output, r.ok ? 'ok' : 'err');
    await loadMarket(true);
    await rescan();
  };

  $('#sk-add-official').onclick = async () => {
    if (busy) return;
    setBusy(true);
    setStatus(L('skills.market.adding', { source: OFFICIAL_MARKET.source }), 'busy');
    const r = await sb.skillsMarketAdd(OFFICIAL_MARKET.source);
    setBusy(false);
    setStatus(r.ok ? L('skills.market.added', { name: r.output }) : L('skills.market.addFailed', { msg: r.output }), r.ok ? 'ok' : 'err');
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
    if (snap && !cliPath(host)) {
      marketList.append(el('div', 'sk-empty', L('skills.market.noCli', { name: host })));
      return;
    }
    if (marketError) {
      marketList.append(el('div', 'sk-empty', L('skills.market.error', { msg: marketError })));
      return;
    }
    if (!market) {
      marketList.append(el('div', 'sk-empty', L('skills.market.loading')));
      return;
    }
    if (!market.length && host === 'codex') {
      // Codex 默认没有配置任何市场，列表是空的；指一下上面的按钮
      marketList.append(el('div', 'sk-empty', L('skills.market.codexEmpty')));
      return;
    }
    const q = search.value.trim().toLowerCase();
    const hits = market.filter((p) => matches(q, p.name, p.description, p.category, p.author, p.marketplace));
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
    // codex 的列表没有安装量，0 就不显示
    [p.marketplace, p.author, p.installCount ? L('skills.market.installs', { n: fmtCount(p.installCount) }) : ''].filter(Boolean).forEach((t, i) => {
      if (i) meta.append(' · ');
      meta.append(el('span', 'nowrap', t)); // 每段不内部换行，避免 "1.3M" 被拆开
    });
    name.append(meta);
    const desc = el('div', 'r-desc', p.description || '—');
    desc.title = p.description;
    desc.onclick = () => desc.classList.toggle('open');
    const acts = el('div', 'r-actions');
    if (p.homepage) {
      const a = el('a', 'muted', L('skills.plugin.homepage'));
      a.href = p.homepage;
      a.target = '_blank';
      acts.append(a);
    }
    if (p.installed) {
      // 已装：点标签跳到插件页看它
      const t = el('span', 'tag ok link', L('skills.market.installed'));
      t.onclick = () => {
        highlightPlugin = pluginKey(p.host, p.id);
        jumpTo('plugins');
      };
      acts.append(t);
    } else {
      const b = el('button', 'primary', L('skills.market.install'));
      b.dataset.cli = p.host;
      b.disabled = !cliPath(p.host) || busy;
      b.onclick = () => {
        const scope = p.host === 'codex' ? 'user' : (scopeSel.value as PluginScope);
        const project = scope === 'user' ? undefined : projectSel.value;
        if (scope !== 'user' && !project) return setStatus(L('skills.market.needProject'), 'err');
        runAction('install', p.host, p.id, p.name, scope, project);
      };
      acts.append(b);
    }
    row.append(name, desc, acts);
    return row;
  }

  // ───────── 执行动作 ─────────
  function setBusy(b: boolean) {
    busy = b;
    // 忙的时候所有行内按钮都禁；需要某个 CLI 的按钮（data-cli="claude|codex"）在没有那个 CLI 时一直禁（底部翻页按钮不在 .sk-row 里，不动）
    dlg
      .querySelectorAll<HTMLButtonElement>('.sk-row button, #sk-market-refresh, #sk-add-official')
      .forEach((x) => (x.disabled = b || (!!x.dataset.cli && !cliPath(x.dataset.cli as PluginHost))));
  }

  async function runAction(action: PluginAction, h: PluginHost, id: string, name: string, scope: PluginScope, projectPath?: string, acceptSha?: string) {
    if (busy) return;
    if (action === 'uninstall' && !acceptSha && !confirm(L('skills.confirmUninstall', { name }))) return;
    const label = L(`skills.action.${action}` as I18nKey);
    setBusy(true);
    setStatus(L('skills.busy', { action: label, name }), 'busy');
    const r = await sb.pluginAction(action, id, { host: h, scope, projectPath, acceptSha });
    setBusy(false);
    if (r.needsConfirm) {
      if (confirm(L('skills.confirmCommand', { name, cmd: r.needsConfirm.command }))) {
        return runAction(action, h, id, name, scope, projectPath, r.needsConfirm.sha256);
      }
      setStatus('', '');
      return;
    }
    if (r.ok) {
      setStatus(L('skills.done', { action: label, name }) + (r.output && r.output !== 'OK' ? '\n' + r.output : ''), 'ok');
      dirty.add(h);
    } else {
      setStatus(L('skills.failed', { action: label, name, msg: r.output }), 'err');
    }
    await rescan();
  }

  return { open };
}
