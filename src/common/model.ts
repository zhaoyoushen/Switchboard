import type { Locale, Note } from './locale';

// ── Sessions ────────────────────────────────────────────────────────────────

/**
 * Where a session stands. On screen: idle and finished are green, working is red,
 * blocked (needs an answer or an approval) is yellow, ended is grey.
 */
export type Phase = 'idle' | 'working' | 'blocked' | 'finished' | 'ended';

export const isCalm = (phase: Phase) => phase === 'idle' || phase === 'finished';
export const isBusy = (phase: Phase) => phase === 'working' || phase === 'blocked';

export interface SessionView {
  id: string;
  agent: string;
  title: string;
  dir: string;
  phase: Phase;
  /** When the current phase began (epoch ms). */
  since: number;
  note: Note | null;
  /** The agent's own conversation id, kept so the conversation can be resumed. */
  resumeToken: string;
  born: number;
  extraArgs: string;
  exitCode?: number;
}

export interface LaunchRequest {
  agent: string;
  title: string;
  dir: string;
  worktree: boolean;
  extraArgs: string;
}

export type LaunchResult = { ok: true; session: SessionView } | { ok: false; reason: string };

// ── Agents ──────────────────────────────────────────────────────────────────

/**
 * How Switchboard learns what an agent is doing:
 *  hooks     – Claude Code HTTP hooks (exact)
 *  codex     – what Codex announces through the terminal, backed by output activity
 *  heuristic – output activity, the terminal bell and a "waiting" pattern (a guess)
 */
export type DetectorKind = 'hooks' | 'codex' | 'heuristic';

export interface AgentSpec {
  id: string;
  label: string;
  /** Two or three characters shown as a badge. */
  tag: string;
  tint: string;
  /** Program name or absolute path. */
  exe: string;
  baseArgs: string;
  detector: DetectorKind;
  /** Regex source; a match means the agent is waiting for the user (codex / heuristic). */
  promptPattern: string;
  /** Silence, in ms, after which a turn is considered over (codex / heuristic). */
  settleMs: number;
  /** Ships with Switchboard (only some fields can be changed). */
  stock: boolean;
  setupHint?: Note;
}

export interface AgentView extends AgentSpec {
  /** Full path of the program, or '' when it is not installed. */
  location: string;
}

/** The fields of a stock agent a user may override. */
export type AgentTweak = Partial<Pick<AgentSpec, 'exe' | 'baseArgs' | 'promptPattern' | 'settleMs'>>;

export const CUSTOM_AGENT_TEMPLATE: Omit<AgentSpec, 'id' | 'label' | 'exe'> = {
  tag: '',
  tint: '#8b929e',
  baseArgs: '',
  detector: 'heuristic',
  promptPattern: String.raw`\(y/n\)|\[y/n\]|\? \(Y/n\)|allow\?|approve|continue\?|press enter`,
  settleMs: 3000,
  stock: false,
};

/** The shortest silence that may count as the end of a turn. */
export const MIN_SETTLE_MS = 500;
/** And the longest, an hour. (Beyond 2^31 ms a timer would fire at once.) */
export const MAX_SETTLE_MS = 3_600_000;

/** A whole id, or one cut short with dots. Some versions draw a spinner behind it. */
const THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-(?:[0-9a-f]{12}|[0-9a-f]{1,11}(?=\.{3}))(?=\.{0,3}(?: [^\p{L}\p{N}]+)?$)/iu;

/** The id, cut short, of the Codex conversation that a terminal title ends with (see detect/codex.ts). */
export function codexThreadIn(title: string): string | null {
  return THREAD_ID.exec(title.split(' | ').at(-1)!)?.[0].toLowerCase() ?? null;
}

/** A title without such ids, which mean nothing to a reader. */
export const withoutThreadId = (title: string) => title.split(' | ').filter((part) => !THREAD_ID.test(part)).join(' | ');

// ── Preferences ─────────────────────────────────────────────────────────────

/** rows: one scrolling column · matrix: fixed columns × rows per screen · fit: sized to the session count */
export type ViewMode = 'rows' | 'matrix' | 'fit';
export const VIEW_MODES: readonly ViewMode[] = ['rows', 'matrix', 'fit'];

export interface Prefs {
  /** '' until the first launch has picked one from the system language. */
  locale: Locale | '';
  recentDir: string;
  recentAgent: string;
  view: ViewMode;
  rowHeight: number;
  matrix: { cols: number; rows: number };
  raiseBlocked: boolean;
  alerts: boolean;
  termFontPx: number;
  userAgents: AgentSpec[];
  stockTweaks: Record<string, AgentTweak>;
  /** Folders added by hand to the Skills panel. */
  extraProjects: string[];
  /** Session ids in the order the user arranged them; sessions not listed come last, oldest first. */
  sessionOrder: string[];
}

export const DEFAULT_PREFS: Prefs = {
  locale: '',
  recentDir: '',
  recentAgent: 'claude',
  view: 'rows',
  rowHeight: 460,
  matrix: { cols: 2, rows: 2 },
  raiseBlocked: false,
  alerts: true,
  termFontPx: 13,
  userAgents: [],
  stockTweaks: {},
  extraProjects: [],
  sessionOrder: [],
};

// ── Skills & plugins ────────────────────────────────────────────────────────

/** The two CLIs that manage plugins; each has its own marketplaces and install folder. */
export type Cli = 'claude' | 'codex';
export const CLIS: readonly Cli[] = ['claude', 'codex'];

/**
 * personal – ~/.claude/skills            project – <project>/.claude/skills
 * plugin   – shipped inside a plugin     cloud   – synced from claude.ai (read-only)
 * codex    – Codex skill folders, listed for reference
 */
export type SkillOrigin = 'personal' | 'project' | 'plugin' | 'cloud' | 'codex';

export interface SkillEntry {
  name: string;
  summary: string;
  origin: SkillOrigin;
  /** Path of the SKILL.md file. */
  doc: string;
  folder: string;
  plugin?: { id: string; cli: Cli };
  project?: string;
  /** Switched off through skillOverrides in a Claude settings file. */
  muted: boolean;
  /** Frontmatter `user-invocable`, when present. */
  slash?: boolean;
  /** False when the frontmatter sets `disable-model-invocation`. */
  implicit?: boolean;
  /** A copy exists in ~/.agents/skills, where Codex looks. */
  mirrored: boolean;
}

export type Reach = 'user' | 'project' | 'local';

export interface PluginParts {
  skills: number;
  commands: number;
  agents: number;
  hooks: boolean;
  mcp: boolean;
}

export interface PluginEntry {
  cli: Cli;
  /** name@marketplace — the same id may be installed under both CLIs. */
  id: string;
  name: string;
  market: string;
  version: string;
  reach: Reach;
  project?: string;
  active: boolean;
  folder: string;
  installedAt: string;
  updatedAt: string;
  summary: string;
  site: string;
  /** null when up to date; otherwise the newer version (possibly '' when it has no name). */
  upgrade: string | null;
  parts: PluginParts;
}

export interface CatalogItem {
  cli: Cli;
  id: string;
  name: string;
  market: string;
  summary: string;
  category: string;
  site: string;
  author: string;
  installs: number;
  present: boolean;
}

export interface Inventory {
  cliPaths: Record<Cli, string>;
  skills: SkillEntry[];
  plugins: PluginEntry[];
  sources: { name: string; from: string; refreshed: string }[];
  projects: string[];
}

export interface CatalogPage {
  items: CatalogItem[];
  failure: string;
  markets: string[];
}

export type PluginVerb = 'install' | 'update' | 'uninstall' | 'enable' | 'disable';

export interface PluginTarget {
  cli: Cli;
  reach: Reach;
  project?: string;
  /** Digest of a marketplace-declared install command the user has agreed to run. */
  approved?: string;
}

export interface OpOutcome {
  ok: boolean;
  text: string;
  /** The CLI wants the user to approve a command before it proceeds. */
  approval?: { command: string; digest: string };
}

export const pluginKey = (cli: Cli, id: string) => `${cli}/${id}`;
