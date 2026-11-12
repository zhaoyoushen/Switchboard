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
  /** Skills 面板里手动添加的项目目录（会话的工作目录会自动纳入） */
  skillProjects: string[];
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
  skillProjects: [],
};

// ─────────────── Skills / 插件 ───────────────

/**
 * skill 的来源：
 * - user：~/.claude/skills/<name>/SKILL.md
 * - project：<项目>/.claude/skills/<name>/SKILL.md
 * - plugin：已安装插件自带的 skills/
 * - synced：claude.ai 同步下来的（~/.claude/skills/synced），只读
 * - codex：~/.codex/skills，只扫描展示
 */
export type SkillSource = 'user' | 'project' | 'plugin' | 'synced' | 'codex';

export interface SkillInfo {
  name: string;
  description: string;
  source: SkillSource;
  /** SKILL.md 完整路径 */
  file: string;
  dir: string;
  /** source=plugin：所属插件 id（name@marketplace） */
  pluginId?: string;
  /** source=plugin：插件装在哪个 CLI 下 */
  pluginHost?: PluginHost;
  /** source=project：项目目录 */
  projectPath?: string;
  /** 在 settings 的 skillOverrides 里被关掉了 */
  disabled: boolean;
  /** frontmatter 里的 user-invocable / disable-model-invocation */
  userInvocable?: boolean;
  modelInvocation?: boolean;
  /** 在 ~/.agents/skills/<name> 已有一份副本（Codex 能用） */
  codexSynced: boolean;
}

export type PluginScope = 'user' | 'project' | 'local';

/**
 * 插件由哪个 CLI 管：`claude plugin …` 还是 `codex plugin …`。
 * 两边的市场 / 插件格式通用（Codex 能直接读 .claude-plugin/marketplace.json），但各装各的。
 */
export type PluginHost = 'claude' | 'codex';

export interface PluginInfo {
  host: PluginHost;
  /** name@marketplace（同一个 id 可能在 claude 和 codex 下各装一份） */
  id: string;
  name: string;
  marketplace: string;
  version: string;
  scope: PluginScope;
  /** scope 为 project/local 时绑定的项目 */
  projectPath?: string;
  enabled: boolean;
  installPath: string;
  installedAt: string;
  lastUpdated: string;
  description: string;
  homepage: string;
  /** 市场里有更新版本 */
  updateAvailable: boolean;
  latestVersion: string;
  components: { skills: number; commands: number; agents: number; hooks: boolean; mcp: boolean };
}

export interface MarketPlugin {
  host: PluginHost;
  id: string;
  name: string;
  marketplace: string;
  description: string;
  category: string;
  homepage: string;
  author: string;
  installCount: number;
  /** 已安装（任一作用域） */
  installed: boolean;
}

export interface SkillsSnapshot {
  /** 是否找到 claude CLI（claude 和 codex 都没有就只能看不能装） */
  claudePath: string;
  /** 是否找到 codex CLI */
  codexPath: string;
  skills: SkillInfo[];
  plugins: PluginInfo[];
  marketplaces: { name: string; source: string; lastUpdated: string }[];
  /** 扫描过的项目目录 */
  projects: string[];
}

export type PluginAction = 'install' | 'update' | 'uninstall' | 'enable' | 'disable';

export interface MarketResult {
  list: MarketPlugin[];
  error: string;
  /** 这个 CLI 已配置的市场名 */
  marketplaces: string[];
}

export interface PluginActionOptions {
  /** 默认 claude */
  host?: PluginHost;
  scope: PluginScope;
  projectPath?: string;
  /** 市场声明了安装命令时，确认后带上其 sha256 重试 */
  acceptSha?: string;
}

export interface PluginActionResult {
  ok: boolean;
  /** 给人看的输出（CLI 的 message 或原始输出） */
  output: string;
  /** CLI 要求确认一条市场声明的命令 */
  needsConfirm?: { command: string; sha256: string };
}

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

  // Skills / 插件
  skillsScan(): Promise<SkillsSnapshot>;
  skillsMarket(host: PluginHost, refresh: boolean): Promise<MarketResult>;
  skillsMarketUpdate(host: PluginHost): Promise<PluginActionResult>;
  /** 给 Codex 加一个市场源（owner/repo 或 git URL），走 `codex plugin marketplace add` */
  skillsMarketAdd(source: string): Promise<PluginActionResult>;
  pluginAction(action: PluginAction, id: string, opts: PluginActionOptions): Promise<PluginActionResult>;
  readSkill(file: string): Promise<string>;
  /** 把一个 skill 文件夹复制到 ~/.agents/skills/<name>（Codex 的个人 skill 目录） */
  copyToCodex(file: string): Promise<PluginActionResult>;
  showInFolder(p: string): void;
}
