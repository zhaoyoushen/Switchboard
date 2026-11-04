/** 会话状态：idle/done 显示绿色，running 红色，waiting 黄色，exited 灰色 */
export type SessionStatus = 'idle' | 'running' | 'waiting' | 'done' | 'exited';

/**
 * 状态检测方式：
 * - claude-hooks：Claude Code 的 http hooks，精确
 * - codex：OSC 9 终端通知 + 输出活动
 * - generic：输出活动 + 响铃/OSC 通知 + "等待"关键词，估算
 */
export type AdapterKind = 'claude-hooks' | 'codex' | 'generic';

export interface AgentProfile {
  id: string;
  name: string;
  /** 卡片上的 2~3 字徽标 */
  badge: string;
  color: string;
  /** 可执行文件名或完整路径 */
  command: string;
  /** 每次启动都会带上的参数 */
  args: string;
  adapter: AdapterKind;
  /** 匹配到时视为 🟡 等待中（generic / codex） */
  waitingRegex: string;
  /** 安静多久（ms）视为本轮结束（generic / codex） */
  quietMs: number;
  builtin: boolean;
  installHint?: string;
}

/** 给界面用：带上是否已安装 */
export interface AgentInfo extends AgentProfile {
  available: boolean;
  resolvedPath: string;
}

export interface SessionInfo {
  /** Switchboard 内部 id */
  id: string;
  agentId: string;
  name: string;
  cwd: string;
  status: SessionStatus;
  /** 进入当前状态的时间戳（ms） */
  statusSince: number;
  /** 最近一条提示消息，例如 "需要授权：Bash" */
  lastMessage: string;
  /** agent 自己的会话 id（claude / codex），用于恢复 */
  agentSessionId: string;
  createdAt: number;
  extraArgs: string;
  exitCode?: number;
}

export interface NewSessionOptions {
  agentId: string;
  name: string;
  cwd: string;
  worktree: boolean;
  extraArgs: string;
}

/** list：单列滚动；grid：自定义 列×行；gridAuto：按会话数自动 */
export type Layout = 'list' | 'grid' | 'gridAuto';

import type { Lang } from './i18n';

export interface AppSettings {
  /** 界面语言；空字符串表示还没选过，首次启动时按系统语言决定 */
  language: Lang | '';
  lastCwd: string;
  lastAgentId: string;
  layout: Layout;
  /** 列表模式下卡片高度（px） */
  cardHeight: number;
  /** 🟡 会话自动置顶 */
  pinWaiting: boolean;
  /** Switchboard 不在前台时弹系统通知 */
  notify: boolean;
  /** 自定义网格的列数 / 行数（1~10） */
  gridCols: number;
  gridRows: number;
  /** 终端字号 */
  fontSize: number;
  /** 用户自定义的 agent */
  customAgents: AgentProfile[];
  /** 对内置 agent 的修改（args / waitingRegex / quietMs） */
  agentOverrides: Record<string, Partial<Pick<AgentProfile, 'args' | 'waitingRegex' | 'quietMs' | 'command'>>>;
}

export const DEFAULT_SETTINGS: AppSettings = {
  language: '',
  lastCwd: '',
  lastAgentId: 'claude',
  layout: 'list',
  cardHeight: 460,
  pinWaiting: false,
  notify: true,
  gridCols: 2,
  gridRows: 2,
  fontSize: 13,
  customAgents: [],
  agentOverrides: {},
};

export interface SwitchboardApi {
  listSessions(): Promise<SessionInfo[]>;
  listAgents(): Promise<AgentInfo[]>;
  saveAgent(profile: AgentProfile): Promise<AgentInfo[]>;
  deleteAgent(id: string): Promise<AgentInfo[]>;
  resetAgent(id: string): Promise<AgentInfo[]>;
  createSession(opts: NewSessionOptions): Promise<{ ok: true; session: SessionInfo } | { ok: false; error: string }>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  closeSession(id: string): Promise<void>;
  restartSession(id: string): Promise<void>;
  markIdle(id: string): void;
  getBuffer(id: string): Promise<string>;
  pickDir(defaultPath?: string): Promise<string | null>;
  getSettings(): Promise<AppSettings>;
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  onData(cb: (id: string, data: string) => void): void;
  onUpdate(cb: (s: SessionInfo) => void): void;
  onRemoved(cb: (id: string) => void): void;
  onFocusSession(cb: (id: string) => void): void;
}
