import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, shell, Tray } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import type { AgentProfile, AppSettings, NewSessionOptions, SessionInfo, SessionStatus } from '../shared/types';
import { BUILTIN_AGENTS, clearResolveCache, CUSTOM_DEFAULTS, listAgentInfo } from './agents/registry';
import { HookServer } from './hookServer';
import { SessionManager } from './sessions';
import { Store } from './store';
import { ensureWorktree } from './worktree';
import { dotIcon, DotColor } from './icons';
import { copyToCodex, marketList, marketplaceAdd, marketplaceUpdate, pluginAction, readSkillFile, scanSkills } from './skills';
import type { PluginAction, PluginActionOptions, PluginHost } from '../shared/types';
import { detectLang, I18nKey, t, tr } from '../shared/i18n';

/** 当前界面语言的翻译 */
const L = (key: I18nKey, params?: Record<string, string | number>) => t(store.settings.language || 'zh', key, params);
const TR = (s: string | undefined) => tr(store.settings.language || 'zh', s);

app.setAppUserModelId('com.yzhao.switchboard');
// 测试用：SWB_USER_DATA 指定独立的数据目录（不影响正式使用的状态）
if (process.env.SWB_USER_DATA) app.setPath('userData', process.env.SWB_USER_DATA);
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const dataDir = app.getPath('userData');
migrateFromClaudeHub(dataDir);
const store = new Store(dataDir);

/** 改名前叫 Claude Hub：首次以 Switchboard 启动时，把旧数据目录里的设置和会话列表搬过来 */
function migrateFromClaudeHub(dir: string) {
  try {
    const oldState = path.join(app.getPath('appData'), 'Claude Hub', 'state.json');
    const newState = path.join(dir, 'state.json');
    if (fs.existsSync(newState) || !fs.existsSync(oldState)) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(oldState, newState);
  } catch (e) {
    console.error('[migrate] 迁移旧数据失败', e);
  }
}
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

const hookServer = new HookServer((id, payload) => sessions.handleHook(id, payload));
const sessions = new SessionManager(store, hookServer, path.join(dataDir, 'hooks'));

function send(channel: string, ...args: unknown[]) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

// ─────────────── 汇总状态：托盘 / 任务栏 ───────────────
function overallColor(list: SessionInfo[]): DotColor {
  if (list.some((s) => s.status === 'waiting')) return 'yellow';
  if (list.some((s) => s.status === 'running')) return 'red';
  if (list.length && list.some((s) => s.status !== 'exited')) return 'green';
  return 'gray';
}

function refreshIndicators() {
  const list = sessions.list();
  const color = overallColor(list);
  const n = (st: SessionStatus) => list.filter((s) => s.status === st).length;
  const done = list.filter((s) => s.status === 'done' || s.status === 'idle').length;
  const tip = `Switchboard — 🟡 ${n('waiting')}  🔴 ${n('running')}  🟢 ${done}`;
  tray?.setImage(dotIcon(color, 16));
  tray?.setToolTip(tip);
  if (win && !win.isDestroyed()) {
    win.setOverlayIcon(color === 'gray' ? null : dotIcon(color, 16), tip);
    win.setTitle(n('waiting') ? L('win.waitingTitle', { n: n('waiting') }) : 'Switchboard');
  }
}

function notify(info: SessionInfo, prev: SessionStatus) {
  if (!store.settings.notify || !Notification.isSupported()) return;
  if (win && win.isFocused() && win.isVisible()) return;
  let title = '';
  let body = '';
  if (info.status === 'waiting') {
    title = L('notif.waiting.title', { name: info.name });
    body = TR(info.lastMessage) || L('notif.waiting.body');
    win?.flashFrame(true);
  } else if (info.status === 'done' && prev === 'running') {
    title = L('notif.done.title', { name: info.name });
    body = TR(info.lastMessage).replace(/^▶\s*/, '') || L('notif.done.body');
  } else {
    return;
  }
  const n = new Notification({ title, body, icon: dotIcon(info.status === 'waiting' ? 'yellow' : 'green', 64) });
  n.on('click', () => {
    showWindow();
    send('session:focus', info.id);
  });
  n.show();
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ─────────────── 窗口 ───────────────
function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 920,
    minWidth: 640,
    minHeight: 400,
    title: 'Switchboard',
    backgroundColor: '#14161a',
    icon: dotIcon('brand', 64),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12') {
      win!.webContents.toggleDevTools();
      e.preventDefault();
    } else if (input.key === 'F5' && input.control) {
      win!.webContents.reload();
      e.preventDefault();
    }
  });
  win.on('focus', () => win?.flashFrame(false));
  win.on('close', (e) => {
    if (quitting) return;
    const busy = sessions.list().filter((s) => s.status === 'running' || s.status === 'waiting');
    if (busy.length) {
      const r = dialog.showMessageBoxSync(win!, {
        type: 'warning',
        buttons: [L('quit.quit'), L('quit.cancel')],
        defaultId: 1,
        cancelId: 1,
        title: 'Switchboard',
        message: L('quit.message', { n: busy.length }),
        detail: L('quit.detail'),
      });
      if (r !== 0) {
        e.preventDefault();
        return;
      }
    }
    quitting = true;
  });
  win.on('closed', () => {
    win = null;
    app.quit();
  });
}

function createTray() {
  tray = new Tray(dotIcon('gray', 16));
  tray.setToolTip('Switchboard');
  tray.on('click', showWindow);
  buildTrayMenu();
}

/** 托盘右键菜单（切换语言后需要重建） */
function buildTrayMenu() {
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: L('tray.show'), click: showWindow },
      { type: 'separator' },
      { label: L('tray.quit'), click: () => win?.close() },
    ]),
  );
}

// ─────────────── IPC ───────────────
function registerIpc() {
  ipcMain.handle('sessions:list', () => sessions.list());
  ipcMain.handle('sessions:buffer', (_e, id: string) => sessions.getBuffer(id));
  ipcMain.handle('sessions:create', (_e, opts: NewSessionOptions) => {
    try {
      const agent = listAgentInfo(store.settings).find((a) => a.id === opts.agentId);
      if (!agent) return { ok: false, error: L('err.unknownAgent', { id: opts.agentId }) };
      if (!agent.available) {
        const hint = agent.installHint ? '\n' + L('err.install', { hint: TR(agent.installHint) }) : '';
        return { ok: false, error: L('err.notInstalled', { cmd: agent.command, name: agent.name }) + hint };
      }
      const name = opts.name.trim() || L('session.defaultName', { n: sessions.list().length + 1 });
      let cwd = opts.cwd.trim() ? path.resolve(opts.cwd.trim()) : '';
      if (!cwd || !fs.existsSync(cwd)) return { ok: false, error: L('err.noDir', { dir: cwd || L('err.empty') }) };
      store.updateSettings({ lastCwd: cwd, lastAgentId: agent.id });
      if (opts.worktree) cwd = ensureWorktree(cwd, name, L);
      return { ok: true, session: sessions.create(agent.id, name, cwd, opts.extraArgs?.trim() ?? '') };
    } catch (e: any) {
      return { ok: false, error: e.message ?? String(e) };
    }
  });
  ipcMain.on('sessions:write', (_e, id: string, data: string) => sessions.write(id, data));
  ipcMain.on('sessions:resize', (_e, id: string, cols: number, rows: number) => sessions.resize(id, cols, rows));
  ipcMain.on('sessions:markIdle', (_e, id: string) => sessions.markIdle(id));
  ipcMain.handle('sessions:close', (_e, id: string) => sessions.close(id));
  ipcMain.handle('sessions:restart', (_e, id: string) => sessions.restart(id));
  ipcMain.handle('dialog:pickDir', async (_e, defaultPath?: string) => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ['openDirectory'],
      defaultPath: defaultPath || store.settings.lastCwd || undefined,
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('settings:get', () => store.settings);
  ipcMain.handle('settings:set', (_e, patch: Partial<AppSettings>) => {
    const langChanged = patch.language !== undefined && patch.language !== store.settings.language;
    const s = store.updateSettings(patch);
    if (langChanged) {
      buildTrayMenu();
      refreshIndicators();
    }
    return s;
  });

  // ── Agent 配置 ──
  ipcMain.handle('agents:list', () => {
    clearResolveCache(); // 打开对话框时重新检测是否已安装
    return listAgentInfo(store.settings);
  });
  ipcMain.handle('agents:save', (_e, p: AgentProfile) => {
    const builtin = BUILTIN_AGENTS.find((b) => b.id === p.id);
    if (builtin) {
      // 内置 agent 只保存可修改的字段
      const overrides = { ...store.settings.agentOverrides, [p.id]: { command: p.command, args: p.args, waitingRegex: p.waitingRegex, quietMs: p.quietMs } };
      store.updateSettings({ agentOverrides: overrides });
    } else {
      const clean: AgentProfile = {
        ...CUSTOM_DEFAULTS,
        ...p,
        id: p.id || `custom-${Date.now().toString(36)}`,
        badge: (p.badge || p.name || '?').slice(0, 3),
        quietMs: Math.max(500, Number(p.quietMs) || CUSTOM_DEFAULTS.quietMs),
        builtin: false,
      };
      const list = store.settings.customAgents.filter((c) => c.id !== clean.id);
      const idx = store.settings.customAgents.findIndex((c) => c.id === clean.id);
      list.splice(idx >= 0 ? idx : list.length, 0, clean);
      store.updateSettings({ customAgents: list });
    }
    clearResolveCache();
    return listAgentInfo(store.settings);
  });
  ipcMain.handle('agents:delete', (_e, id: string) => {
    store.updateSettings({ customAgents: store.settings.customAgents.filter((c) => c.id !== id) });
    return listAgentInfo(store.settings);
  });
  ipcMain.handle('agents:reset', (_e, id: string) => {
    const overrides = { ...store.settings.agentOverrides };
    delete overrides[id];
    store.updateSettings({ agentOverrides: overrides });
    return listAgentInfo(store.settings);
  });

  // ── Skills / 插件 ──
  const scan = () => {
    clearResolveCache();
    // 项目 skill 的扫描范围：手动添加的项目 + 所有会话的工作目录 + 上次用的目录
    const dirs = [...store.settings.skillProjects, ...sessions.list().map((s) => s.cwd), store.settings.lastCwd];
    return scanSkills(dirs);
  };
  ipcMain.handle('skills:scan', () => scan());
  const hostOf = (h: unknown): PluginHost => (h === 'codex' ? 'codex' : 'claude');
  ipcMain.handle('skills:market', (_e, host: PluginHost, refresh: boolean) => {
    const h = hostOf(host);
    return marketList(h, !!refresh, new Set(scan().plugins.filter((p) => p.host === h).map((p) => p.id)));
  });
  ipcMain.handle('skills:marketUpdate', (_e, host: PluginHost) => marketplaceUpdate(hostOf(host)));
  ipcMain.handle('skills:marketAdd', (_e, source: string) => marketplaceAdd(String(source ?? '')));
  ipcMain.handle('skills:pluginAction', (_e, action: PluginAction, id: string, opts: PluginActionOptions) => pluginAction(action, id, opts));
  ipcMain.handle('skills:read', (_e, file: string) => readSkillFile(file));
  ipcMain.handle('skills:copyToCodex', (_e, file: string) => copyToCodex(file));
  ipcMain.on('skills:showInFolder', (_e, p: string) => {
    if (typeof p === 'string' && p && fs.existsSync(p)) shell.showItemInFolder(p);
  });
}

// ─────────────── 启动 ───────────────
app.on('second-instance', showWindow);

app.whenReady().then(async () => {
  // 第一次运行：按系统语言选择界面语言（之后以用户的选择为准）
  if (!store.settings.language) store.updateSettings({ language: detectLang(app.getLocale()) });
  await hookServer.start();
  registerIpc();

  sessions.on('data', (id: string, data: string) => send('session:data', id, data));
  sessions.on('update', (info: SessionInfo) => {
    send('session:update', info);
    refreshIndicators();
  });
  sessions.on('removed', (id: string) => {
    send('session:removed', id);
    refreshIndicators();
  });
  sessions.on('status', (info: SessionInfo, prev: SessionStatus) => notify(info, prev));

  createWindow();
  createTray();
  sessions.restoreAll();
  refreshIndicators();
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  sessions.killAll();
  hookServer.stop();
  store.flush();
  tray?.destroy();
});
