import { dialog, ipcMain, shell as osShell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { Calls, Casts } from '../common/ipc';
import { renderNote, type Locale, type TextKey, type Vars } from '../common/locale';
import type { Cli, LaunchRequest, LaunchResult, Prefs } from '../common/model';
import { agentViews, isStock, removeAgent, restoreStockAgent, storeAgent } from './agents/catalog';
import { expandHome, forgetLocations } from './agents/which';
import { addCodexMarket, catalog, mirrorToCodex, pluginOp, readDoc, syncMarkets, takeInventory } from './extensions';
import { folderFault } from './extensions/places';
import { worktreeFor, WorktreeError } from './gitWorktree';
import type { Shell } from './shell';
import type { Vault } from './state';
import type { SessionHub } from './terminal/hub';

export interface IpcContext {
  vault: Vault;
  hub: SessionHub;
  shell: Shell;
  locale(): Locale;
  say(key: TextKey, vars?: Vars): string;
}

type Handler<F> = F extends (...args: infer A) => infer R ? (...args: A) => R | Promise<R> : never;

function answer<K extends keyof Calls>(name: K, handler: Handler<Calls[K]>) {
  ipcMain.handle(name, (_event, ...args) => (handler as (...a: unknown[]) => unknown)(...args));
}

function receive<K extends keyof Casts>(name: K, handler: Casts[K]) {
  ipcMain.on(name, (_event, ...args) => (handler as (...a: unknown[]) => void)(...args));
}

const asCli = (value: unknown): Cli => (value === 'codex' ? 'codex' : 'claude');

export function wireIpc(ctx: IpcContext) {
  const { vault, hub, shell, say } = ctx;
  const agents = () => agentViews(vault.prefs);
  const applyPrefs = (patch: Partial<Prefs>) => vault.patchPrefs(patch);

  // ── Sessions ──
  answer('session.all', () => hub.views());
  answer('session.scrollback', (id) => hub.history(id));
  answer('session.close', (id) => hub.close(id));
  answer('session.reboot', (id) => hub.reboot(id));
  answer('session.launch', (request) => launch(ctx, request));
  receive('session.input', (id, data) => hub.type(id, data));
  receive('session.fit', (id, cols, rows) => hub.fit(id, cols, rows));
  receive('session.rest', (id) => hub.rest(id));

  // ── Preferences ──
  answer('prefs.get', () => vault.prefs);
  answer('prefs.patch', (patch) => {
    const localeChanges = patch.locale !== undefined && patch.locale !== vault.prefs.locale;
    const next = applyPrefs(patch);
    if (localeChanges) {
      shell.relabelTray();
      shell.refreshSummary();
    }
    return next;
  });
  answer('dialog.folder', async (startAt) => {
    const window = shell.browserWindow;
    if (!window) return null;
    const picked = await dialog.showOpenDialog(window, {
      properties: ['openDirectory'],
      defaultPath: startAt || vault.prefs.recentDir || undefined,
    });
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  });
  answer('dialog.confirm', (question) => shell.confirm(String(question ?? '')));
  answer('notice.all', () => {
    vault.told();
    return shell.notices();
  });
  receive('notice.dismiss', (id) => shell.dismissNotice(id));

  // ── Agents ──
  answer('agent.all', () => {
    forgetLocations(); // the dialog is opening: look again for what is installed
    return agents();
  });
  answer('agent.save', (spec) => {
    applyPrefs(storeAgent(vault.prefs, spec));
    forgetLocations();
    return agents();
  });
  answer('agent.remove', (id) => {
    if (!isStock(id)) applyPrefs(removeAgent(vault.prefs, id));
    return agents();
  });
  answer('agent.restore', (id) => {
    applyPrefs(restoreStockAgent(vault.prefs, id));
    return agents();
  });

  // ── Skills & plugins ──
  const inventory = () => {
    forgetLocations();
    // Project skills are looked for in: folders added by hand, every session's directory, the last one used.
    const { extraProjects, recentDir } = vault.prefs;
    return takeInventory([...extraProjects, ...hub.views().map((view) => view.dir), recentDir]);
  };
  answer('ext.inventory', inventory);
  answer('ext.catalog', (cli, fresh) => {
    const which = asCli(cli);
    const installed = new Set<string>();
    for (const plugin of inventory().plugins) if (plugin.cli === which) installed.add(plugin.id);
    return catalog(which, fresh === true, installed);
  });
  answer('ext.syncMarkets', (cli) => syncMarkets(asCli(cli)));
  answer('ext.addMarket', (source) => addCodexMarket(String(source ?? '')));
  answer('ext.plugin', (verb, id, target) => pluginOp(verb, String(id ?? ''), target));
  answer('ext.doc', (file) => readDoc(file));
  answer('ext.mirror', (file) => mirrorToCodex(String(file ?? '')));
  receive('shell.reveal', (target) => {
    if (typeof target === 'string' && target && fs.existsSync(target)) osShell.showItemInFolder(target);
  });
}

const WORKTREE_FAULT = { 'not-a-repo': 'fault.notGit', 'folder-taken': 'fault.worktreeTaken', 'git-failed': 'fault.worktree' } as const;

export async function launch(ctx: Pick<IpcContext, 'vault' | 'hub' | 'locale' | 'say'>, request: LaunchRequest): Promise<LaunchResult> {
  const { vault, hub, say } = ctx;
  const refuse = (reason: string): LaunchResult => ({ ok: false, reason });
  try {
    const agent = agentViews(vault.prefs).find((candidate) => candidate.id === request.agent);
    if (!agent) return refuse(say('fault.unknownAgent', { id: request.agent }));
    if (!agent.location) {
      const lines = [say('fault.notInstalled', { exe: agent.exe, name: agent.label })];
      if (agent.setupHint) lines.push(say('fault.setup', { hint: renderNote(ctx.locale(), agent.setupHint) }));
      return refuse(lines.join('\n'));
    }

    const typedDir = (request.dir ?? '').trim();
    if (!typedDir) return refuse(say('fault.noDir', { dir: say('fault.emptyDir') }));
    let dir = path.resolve(expandHome(typedDir));
    const fault = folderFault(dir);
    if (fault) return refuse(say(fault, { dir }));

    const title = (request.title ?? '').trim() || say('session.defaultTitle', { n: hub.size + 1 });
    const recent = { recentDir: dir, recentAgent: agent.id };
    if (request.worktree) {
      try {
        dir = await worktreeFor(dir, title);
      } catch (err) {
        if (!(err instanceof WorktreeError)) throw err;
        return refuse(say(WORKTREE_FAULT[err.code], { dir: err.detail, why: err.detail }));
      }
    }
    vault.patchPrefs(recent);
    return { ok: true, session: hub.open(agent.id, title, dir, (request.extraArgs ?? '').trim()) };
  } catch (err: any) {
    return refuse(err?.message ?? String(err));
  }
}
