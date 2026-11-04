import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentInfo, AgentProfile, AppSettings } from '../../shared/types';
import { msg } from '../../shared/i18n';

export const BUILTIN_AGENTS: AgentProfile[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    badge: 'CC',
    color: '#d97757',
    command: 'claude',
    args: '',
    adapter: 'claude-hooks',
    waitingRegex: '',
    quietMs: 0,
    builtin: true,
    installHint: msg('install.claude'),
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    badge: 'CX',
    color: '#10a37f',
    command: 'codex',
    // 让 Codex 把"回合结束 / 请求审批"写成 OSC 9 终端通知，Switchboard 从输出流里截获
    args: '-c tui.notifications=true -c tui.notification_method=osc9',
    adapter: 'codex',
    waitingRegex: 'approval requested|wants to (edit|run)|would you like to|allow command|approve|\\[y/n\\]|\\(y/n\\)',
    quietMs: 4000,
    builtin: true,
    installHint: msg('install.codex'),
  },
];

/** 新建自定义 agent 的默认值 */
export const CUSTOM_DEFAULTS: Omit<AgentProfile, 'id' | 'name' | 'command'> = {
  badge: '',
  color: '#8b929e',
  args: '',
  adapter: 'generic',
  waitingRegex: '\\(y/n\\)|\\[y/n\\]|\\? \\(Y/n\\)|allow\\?|approve|continue\\?|press enter',
  quietMs: 3000,
  builtin: false,
};

const resolveCache = new Map<string, { at: number; path: string }>();

/** 在 PATH 里找可执行文件：优先 .exe，其次 .cmd/.bat */
export function resolveCommand(command: string): string {
  if (!command) return '';
  if (path.isAbsolute(command)) return fs.existsSync(command) ? command : '';
  const hit = resolveCache.get(command);
  if (hit && Date.now() - hit.at < 30_000) return hit.path;
  let result = '';
  try {
    const out = execFileSync('where.exe', [command], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    result =
      lines.find((l) => /\.exe$/i.test(l)) ?? lines.find((l) => /\.(cmd|bat)$/i.test(l)) ?? lines.find((l) => /\.\w+$/.test(l)) ?? '';
  } catch {
    /* 未找到 */
  }
  resolveCache.set(command, { at: Date.now(), path: result });
  return result;
}

export function clearResolveCache() {
  resolveCache.clear();
}

export function getProfiles(settings: AppSettings): AgentProfile[] {
  const builtins = BUILTIN_AGENTS.map((b) => ({ ...b, ...(settings.agentOverrides[b.id] ?? {}) }));
  return [...builtins, ...settings.customAgents.map((c) => ({ ...CUSTOM_DEFAULTS, ...c, builtin: false }))];
}

export function getProfile(settings: AppSettings, id: string): AgentProfile | undefined {
  return getProfiles(settings).find((p) => p.id === id);
}

export function listAgentInfo(settings: AppSettings): AgentInfo[] {
  return getProfiles(settings).map((p) => {
    const resolvedPath = resolveCommand(p.command);
    return { ...p, available: !!resolvedPath, resolvedPath };
  });
}
