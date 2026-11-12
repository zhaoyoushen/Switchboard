/**
 * Skills / 插件：扫描本机已有的 skill，并把 `claude plugin …` CLI 包一层给界面用。
 *
 * 扫描全部走文件系统（快，不依赖 CLI）；只有安装 / 更新 / 卸载 / 启用 / 禁用 和拉市场列表走 CLI。
 * 不直接改用户的 settings.json —— 改动都交给 claude CLI 自己做。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  MarketPlugin,
  MarketResult,
  PluginAction,
  PluginActionOptions,
  PluginActionResult,
  PluginHost,
  PluginInfo,
  PluginScope,
  SkillInfo,
  SkillsSnapshot,
} from '../shared/types';
import { resolveCommand } from './agents/registry';

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');
const PLUGINS_DIR = path.join(CLAUDE_DIR, 'plugins');
const USER_SKILLS_DIR = path.join(CLAUDE_DIR, 'skills');
/**
 * Codex 的 skill 目录（同一套 SKILL.md 格式，Agent Skills 开放标准）：
 * 官方文档写的是 ~/.agents/skills（个人）和 <仓库>/.agents/skills（项目）；
 * ~/.codex/skills 没写进文档，但 Codex 自带的 skill-installer 往那里装，实际也会被读到。
 */
const AGENTS_SKILLS_DIR = path.join(HOME, '.agents', 'skills');
const CODEX_USER_SKILL_DIRS = [AGENTS_SKILLS_DIR, path.join(HOME, '.codex', 'skills')];

/** Codex 的数据目录：插件装在 plugins/cache/<市场>/<插件>/<版本>，市场快照在 .tmp/marketplaces/<市场> */
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
const CODEX_PLUGIN_CACHE = path.join(CODEX_HOME, 'plugins', 'cache');
const CODEX_MARKETPLACES_DIR = path.join(CODEX_HOME, '.tmp', 'marketplaces');

const PLUGIN_ID_RE = /^[\w.-]+(@[\w.-]+)?$/;
/** `codex plugin marketplace add` 的来源：owner/repo 或 https git URL */
const MARKET_SOURCE_RE = /^([\w.-]+\/[\w.-]+|https:\/\/[\w.-]+\/[\w./-]+)$/;

// ─────────────── 小工具 ───────────────

function readJson<T = any>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isDir(p: string) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function subdirs(p: string): string[] {
  try {
    return fs
      .readdirSync(p, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => path.join(p, d.name));
  } catch {
    return [];
  }
}

function countFiles(dir: string, ext: string): number {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(ext)).length;
  } catch {
    return 0;
  }
}

const normPath = (p: string) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();

/**
 * 解析 SKILL.md 开头的 YAML frontmatter。只处理 skill 里会出现的几种写法：
 * 单行、带引号跨行、`>` / `|` 块、以及缩进续行。
 */
export function parseFrontmatter(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return out;
  let end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) end = lines.length;
  let i = 1;
  while (i < end) {
    const m = /^([\w-]+):\s*(.*)$/.exec(lines[i]);
    if (!m) {
      i++;
      continue;
    }
    const key = m[1];
    let v = m[2].replace(/\s+#.*$/, '').trim(); // 去掉行尾注释
    i++;
    const collect = (keep: (l: string) => boolean) => {
      const parts: string[] = [];
      while (i < end && keep(lines[i])) parts.push(lines[i].trim()), i++;
      return parts;
    };
    if (/^[>|]/.test(v)) {
      // 块标量：后面缩进的行都算
      const parts = collect((l) => /^\s+\S/.test(l) || l.trim() === '');
      v = parts.join(' ');
    } else if (/^["']/.test(v)) {
      const q = v[0];
      if (!(v.length > 1 && v.endsWith(q) && !v.endsWith('\\' + q))) {
        const parts = collect((l) => !new RegExp(`${q}\\s*$`).test(lines[i - 1]));
        v = [v, ...parts].join(' ');
      }
      v = v.slice(1).replace(new RegExp(`${q}$`), '').replace(/\\(["'])/g, '$1');
    } else {
      // 普通标量的缩进续行
      const parts = collect((l) => /^\s+\S/.test(l) && !/^\s*[\w-]+:\s/.test(l));
      v = [v, ...parts].join(' ');
    }
    out[key] = v.replace(/\s+/g, ' ').trim();
  }
  return out;
}

function readSkillDir(dir: string, source: SkillInfo['source'], extra: Partial<SkillInfo> = {}): SkillInfo | null {
  const file = path.join(dir, 'SKILL.md');
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const fm = parseFrontmatter(text);
  const bool = (s: string | undefined) => (s === undefined ? undefined : /^(true|yes|1)$/i.test(s));
  return {
    name: fm.name || path.basename(dir),
    description: fm.description || '',
    source,
    file,
    dir,
    disabled: false,
    userInvocable: bool(fm['user-invocable']),
    modelInvocation: fm['disable-model-invocation'] === undefined ? undefined : !bool(fm['disable-model-invocation']),
    codexSynced: source !== 'codex' && fs.existsSync(path.join(AGENTS_SKILLS_DIR, path.basename(dir), 'SKILL.md')),
    ...extra,
  };
}

/** 一个目录下的 skill：直接子目录有 SKILL.md 的算一个；没有但有 skills/ 的（skills-dir 插件）再往下找一层 */
function scanSkillsRoot(root: string, source: SkillInfo['source'], extra: Partial<SkillInfo> = {}): SkillInfo[] {
  const out: SkillInfo[] = [];
  for (const dir of subdirs(root)) {
    if (path.basename(dir) === 'synced' && root === USER_SKILLS_DIR) continue;
    const s = readSkillDir(dir, source, extra);
    if (s) out.push(s);
    else if (isDir(path.join(dir, 'skills'))) for (const d of subdirs(path.join(dir, 'skills'))) {
      const n = readSkillDir(d, source, extra);
      if (n) out.push(n);
    }
  }
  return out;
}

// ─────────────── settings 里的开关 ───────────────

interface SettingsBits {
  enabledPlugins: Record<string, boolean>;
  skillOverrides: Record<string, string>;
}

function readSettingsBits(file: string): SettingsBits {
  const j = readJson(file) ?? {};
  return { enabledPlugins: j.enabledPlugins ?? {}, skillOverrides: j.skillOverrides ?? {} };
}

function projectSettingsFiles(projectPath: string) {
  return [path.join(projectPath, '.claude', 'settings.json'), path.join(projectPath, '.claude', 'settings.local.json')];
}

function skillOff(overrides: Record<string, string>[], ...names: string[]) {
  return overrides.some((o) => names.some((n) => o[n] === 'off'));
}

// ─────────────── 市场索引 ───────────────

interface MarketplaceEntry {
  name: string;
  description?: string;
  category?: string;
  homepage?: string;
  author?: { name?: string } | string;
  source?: string | { source: string; url?: string; path?: string; ref?: string; sha?: string };
}

interface KnownMarketplace {
  source?: { source?: string; repo?: string; url?: string; path?: string };
  installLocation?: string;
  lastUpdated?: string;
}

function knownMarketplaces(): Record<string, KnownMarketplace> {
  return readJson(path.join(PLUGINS_DIR, 'known_marketplaces.json')) ?? {};
}

/** 读一个市场目录里的 marketplace.json，按插件名索引（Codex 自己的位置是 .agents/plugins，也认 .claude-plugin） */
function marketplaceIndexAt(dir: string): Map<string, MarketplaceEntry> {
  const j = readJson(path.join(dir, '.claude-plugin', 'marketplace.json')) ?? readJson(path.join(dir, '.agents', 'plugins', 'marketplace.json'));
  const map = new Map<string, MarketplaceEntry>();
  for (const p of j?.plugins ?? []) if (p?.name) map.set(p.name, p);
  return map;
}

function marketplaceIndex(name: string, km: KnownMarketplace): Map<string, MarketplaceEntry> {
  return marketplaceIndexAt(km.installLocation || path.join(PLUGINS_DIR, 'marketplaces', name));
}

/** 插件清单：Claude 的在 .claude-plugin/plugin.json，Codex 原生插件在 .codex-plugin/plugin.json */
function readPluginManifest(dir: string): any {
  return readJson(path.join(dir, '.claude-plugin', 'plugin.json')) ?? readJson(path.join(dir, '.codex-plugin', 'plugin.json')) ?? {};
}

/** 市场里该插件的最新版本标识：相对路径插件读其 plugin.json 的 version，否则用 source.sha */
function latestOf(entry: MarketplaceEntry | undefined, mktDir: string): { version: string; sha: string } {
  if (!entry) return { version: '', sha: '' };
  if (typeof entry.source === 'string') {
    return { version: readPluginManifest(path.join(mktDir, entry.source)).version ?? '', sha: '' };
  }
  return { version: entry.source?.ref && !/^(main|master|HEAD)$/i.test(entry.source.ref) ? entry.source.ref : '', sha: entry.source?.sha ?? '' };
}

function pluginComponents(installPath: string, skills: number): PluginInfo['components'] {
  return {
    skills,
    commands: countFiles(path.join(installPath, 'commands'), '.md'),
    agents: countFiles(path.join(installPath, 'agents'), '.md'),
    hooks: fs.existsSync(path.join(installPath, 'hooks', 'hooks.json')) || fs.existsSync(path.join(installPath, 'hooks.json')),
    mcp: fs.existsSync(path.join(installPath, '.mcp.json')),
  };
}

// ─────────────── Codex 的插件 ───────────────

/**
 * 只读 ~/.codex/config.toml 里我们关心的两种表：
 *   [plugins."name@market"]  enabled = true|false
 *   [marketplaces.name]      source = "…"
 * 不是完整的 TOML 解析；写入一律交给 codex CLI。
 */
function codexConfig(): { plugins: Record<string, boolean>; marketplaces: Record<string, string> } {
  const plugins: Record<string, boolean> = {};
  const marketplaces: Record<string, string> = {};
  let text = '';
  try {
    text = fs.readFileSync(path.join(CODEX_HOME, 'config.toml'), 'utf8');
  } catch {
    return { plugins, marketplaces };
  }
  let cur: { kind: 'plugin' | 'market'; key: string } | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^\[(.+)\]$/.exec(line);
    if (head) {
      const p = /^plugins\."([^"]+)"$/.exec(head[1]);
      const m = /^marketplaces\.(?:"([^"]+)"|([\w-]+))$/.exec(head[1]);
      cur = p ? { kind: 'plugin', key: p[1] } : m ? { kind: 'market', key: m[1] ?? m[2] } : null;
      if (cur?.kind === 'plugin') plugins[cur.key] ??= true;
      if (cur?.kind === 'market') marketplaces[cur.key] ??= '';
      continue;
    }
    if (!cur) continue;
    const kv = /^([\w-]+)\s*=\s*(.+?)\s*(#.*)?$/.exec(line);
    if (!kv) continue;
    if (cur.kind === 'plugin' && kv[1] === 'enabled') plugins[cur.key] = kv[2] !== 'false';
    if (cur.kind === 'market' && kv[1] === 'source') marketplaces[cur.key] = kv[2].replace(/^["']|["']$/g, '');
  }
  return { plugins, marketplaces };
}

/** Codex 某个市场的本地目录：git 市场在 .tmp/marketplaces/<名>，本地市场就是 source 自己 */
function codexMarketDir(name: string, source: string): string {
  const snap = path.join(CODEX_MARKETPLACES_DIR, name);
  return isDir(snap) || !source || !isDir(source) ? snap : source;
}

function scanCodexPlugins(skills: SkillInfo[], plugins: PluginInfo[]) {
  const cfg = codexConfig();
  for (const mktPath of subdirs(CODEX_PLUGIN_CACHE)) {
    const marketplace = path.basename(mktPath);
    const mktDir = codexMarketDir(marketplace, cfg.marketplaces[marketplace] ?? '');
    const index = marketplaceIndexAt(mktDir);
    for (const plPath of subdirs(mktPath)) {
      // 每个版本一个目录，取最新的那个
      const versions = subdirs(plPath)
        .map((d) => ({ d, t: fs.statSync(d).mtimeMs }))
        .sort((a, b) => b.t - a.t);
      if (!versions.length) continue;
      const installPath = versions[0].d;
      const name = path.basename(plPath);
      const id = `${name}@${marketplace}`;
      const pj = readPluginManifest(installPath);
      const entry = index.get(name);
      const version: string = pj.version || path.basename(installPath);
      const latest = latestOf(entry, mktDir);

      const pluginSkills: SkillInfo[] = [];
      for (const d of subdirs(path.join(installPath, 'skills'))) {
        const s = readSkillDir(d, 'plugin', { pluginId: id, pluginHost: 'codex', codexSynced: false });
        if (s) pluginSkills.push(s);
      }
      skills.push(...pluginSkills);

      const stat = fs.statSync(installPath);
      plugins.push({
        host: 'codex',
        id,
        name,
        marketplace,
        version,
        scope: 'user',
        enabled: cfg.plugins[id] ?? true,
        installPath,
        installedAt: stat.birthtime.toISOString(),
        lastUpdated: stat.mtime.toISOString(),
        description: pj.description || entry?.description || '',
        homepage: pj.homepage || entry?.homepage || (typeof entry?.source === 'object' ? entry.source.url ?? '' : '') || '',
        // 按 sha 钉住的插件 Codex 不记录装的是哪个 commit，只能比版本号
        updateAvailable: !!latest.version && latest.version !== version,
        latestVersion: latest.version,
        components: pluginComponents(installPath, pluginSkills.length),
      });
    }
  }
}

// ─────────────── 扫描 ───────────────

export function scanSkills(projectDirs: string[]): SkillsSnapshot {
  const userBits = readSettingsBits(path.join(CLAUDE_DIR, 'settings.json'));
  const skills: SkillInfo[] = [];
  const plugins: PluginInfo[] = [];

  // 项目
  const seen = new Set<string>();
  const projects: string[] = [];
  for (const p of projectDirs) {
    if (!p || !isDir(p)) continue;
    const k = normPath(p);
    if (seen.has(k)) continue;
    seen.add(k);
    projects.push(p);
    const bits = projectSettingsFiles(p).map(readSettingsBits);
    const over = [userBits.skillOverrides, ...bits.map((b) => b.skillOverrides)];
    for (const s of scanSkillsRoot(path.join(p, '.claude', 'skills'), 'project', { projectPath: p })) {
      s.disabled = skillOff(over, s.name);
      skills.push(s);
    }
  }

  // 个人
  for (const s of scanSkillsRoot(USER_SKILLS_DIR, 'user')) {
    s.disabled = skillOff([userBits.skillOverrides], s.name);
    skills.push(s);
  }

  // 插件
  const km = knownMarketplaces();
  const mktIndex = new Map<string, Map<string, MarketplaceEntry>>();
  const installed = readJson(path.join(PLUGINS_DIR, 'installed_plugins.json'));
  const entries: [string, any][] = [];
  for (const [id, v] of Object.entries<any>(installed?.plugins ?? {})) {
    for (const e of Array.isArray(v) ? v : [v]) entries.push([id, e]);
  }
  for (const [id, e] of entries) {
    const at = id.lastIndexOf('@');
    const name = at > 0 ? id.slice(0, at) : id;
    const marketplace = at > 0 ? id.slice(at + 1) : '';
    const scope: PluginScope = e.scope === 'project' || e.scope === 'local' ? e.scope : 'user';
    const projectPath: string | undefined = e.projectPath || undefined;
    const installPath: string = e.installPath || '';

    // 启用状态按作用域从对应的 settings 文件读；没写过就是默认启用
    let enabledMap = userBits.enabledPlugins;
    if (scope !== 'user' && projectPath) {
      const files = projectSettingsFiles(projectPath);
      enabledMap = readSettingsBits(scope === 'project' ? files[0] : files[1]).enabledPlugins;
    }
    const enabled = enabledMap[id] ?? true;

    const pj = readJson(path.join(installPath, '.claude-plugin', 'plugin.json')) ?? {};
    if (!mktIndex.has(marketplace)) mktIndex.set(marketplace, km[marketplace] ? marketplaceIndex(marketplace, km[marketplace]) : new Map());
    const entry = mktIndex.get(marketplace)!.get(name);
    const mktDir = km[marketplace]?.installLocation || path.join(PLUGINS_DIR, 'marketplaces', marketplace);
    const latest = latestOf(entry, mktDir);
    const version: string = e.version || pj.version || '';
    const updateAvailable = latest.sha ? !!e.gitCommitSha && latest.sha !== e.gitCommitSha : !!latest.version && latest.version !== version;

    const skillsDir = path.join(installPath, 'skills');
    const pluginSkills: SkillInfo[] = [];
    for (const d of subdirs(skillsDir)) {
      const s = readSkillDir(d, 'plugin', { pluginId: id, pluginHost: 'claude' });
      if (!s) continue;
      const over = [userBits.skillOverrides, ...(projectPath ? projectSettingsFiles(projectPath).map((f) => readSettingsBits(f).skillOverrides) : [])];
      s.disabled = skillOff(over, s.name, `${name}:${s.name}`);
      pluginSkills.push(s);
    }
    skills.push(...pluginSkills);

    plugins.push({
      host: 'claude',
      id,
      name,
      marketplace,
      version,
      scope,
      projectPath,
      enabled,
      installPath,
      installedAt: e.installedAt ?? '',
      lastUpdated: e.lastUpdated ?? '',
      description: pj.description || entry?.description || '',
      homepage: pj.homepage || entry?.homepage || (typeof entry?.source === 'object' ? entry.source.url ?? '' : '') || '',
      updateAvailable,
      latestVersion: latest.version || (latest.sha ? latest.sha.slice(0, 7) : ''),
      components: pluginComponents(installPath, pluginSkills.length),
    });
  }

  // Codex 装的插件（~/.codex/plugins/cache）
  try {
    scanCodexPlugins(skills, plugins);
  } catch {
    /* 目录结构不认识就当没有 */
  }

  // claude.ai 同步的
  for (const dir of subdirs(path.join(USER_SKILLS_DIR, 'synced'))) {
    const manifest = readJson(path.join(dir, 'manifest.json'));
    const byId = new Map<string, any>((manifest?.skills ?? []).map((s: any) => [s.skillId ?? s.name, s]));
    for (const d of subdirs(dir)) {
      const s = readSkillDir(d, 'synced');
      if (!s) continue;
      const m = byId.get(path.basename(d));
      if (m?.description && !s.description) s.description = m.description;
      skills.push(s);
    }
  }

  // Codex（只展示）：个人目录 + 各项目的 .agents/skills
  for (const dir of CODEX_USER_SKILL_DIRS) for (const s of scanSkillsRoot(dir, 'codex')) skills.push(s);
  for (const p of projects) for (const s of scanSkillsRoot(path.join(p, '.agents', 'skills'), 'codex', { projectPath: p })) skills.push(s);

  return {
    claudePath: resolveCommand('claude'),
    codexPath: resolveCommand('codex'),
    skills,
    plugins,
    marketplaces: Object.entries(km).map(([name, m]) => ({
      name,
      source: m.source?.repo || m.source?.url || m.source?.path || m.source?.source || '',
      lastUpdated: m.lastUpdated ?? '',
    })),
    projects,
  };
}

// ─────────────── 调 claude CLI ───────────────

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(host: PluginHost, args: string[], cwd?: string, timeoutMs = 10 * 60_000): Promise<RunResult> {
  return new Promise((resolve) => {
    const exe = resolveCommand(host);
    if (!exe) return resolve({ code: -1, stdout: '', stderr: `${host} CLI not found` });
    const useShell = /\.(cmd|bat)$/i.test(exe);
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' };
    // Codex 用 git clone 拉市场，Windows 上深层路径会 "Filename too long"；只对这次调用打开 core.longpaths
    if (host === 'codex' && !env.GIT_CONFIG_COUNT) {
      env.GIT_CONFIG_COUNT = '1';
      env.GIT_CONFIG_KEY_0 = 'core.longpaths';
      env.GIT_CONFIG_VALUE_0 = 'true';
    }
    const child = spawn(useShell ? `"${exe}"` : exe, args, {
      cwd: cwd && isDir(cwd) ? cwd : HOME,
      windowsHide: true,
      shell: useShell,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill();
      stderr += '\n[timeout]';
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + '\n' + e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** `--json` 模式下 CLI 在 stdout 打一行 JSON；找最后一行能解析的 */
function lastJsonLine(stdout: string): any {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/^[\[{]/.test(lines[i])) continue;
    try {
      return JSON.parse(lines[i]);
    } catch {
      /* 继续 */
    }
  }
  return null;
}

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '').trim();

/** codex 的 --json 输出是多行的整段 JSON；失败时 stdout 为空，stderr 里是 "Error: …"（前面可能有 WARNING 行） */
function parseJson(stdout: string): any {
  try {
    return JSON.parse(stdout);
  } catch {
    return lastJsonLine(stdout);
  }
}
const codexError = (r: RunResult) =>
  strip(r.stderr)
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^WARNING:/i.test(l))
    .join('\n')
    .replace(/^Error:\s*/i, '') ||
  strip(r.stdout) ||
  `exit ${r.code}`;

async function codexPluginAction(action: PluginAction, id: string): Promise<PluginActionResult> {
  if (action === 'enable' || action === 'disable') {
    // codex CLI 没有启用 / 禁用的子命令（要在 TUI 的 /plugins 里切），我们不直接改 config.toml
    return { ok: false, output: 'Codex: use /plugins inside codex to enable or disable a plugin' };
  }
  if (action === 'update') {
    // 没有单独的 update：先刷新这个市场的快照，再 add 一次装上当前版本
    const market = id.slice(id.lastIndexOf('@') + 1);
    const up = await runCli('codex', ['plugin', 'marketplace', 'upgrade', market], HOME, 5 * 60_000);
    marketCache.delete('codex');
    if (up.code !== 0) return { ok: false, output: codexError(up) };
  }
  const r = await runCli('codex', ['plugin', action === 'uninstall' ? 'remove' : 'add', id, '--json'], HOME);
  if (r.code !== 0) return { ok: false, output: codexError(r) };
  const j = parseJson(r.stdout);
  return { ok: true, output: j?.version ? `${j.name ?? id} ${j.version}` : 'OK' };
}

export async function pluginAction(action: PluginAction, id: string, opts: PluginActionOptions): Promise<PluginActionResult> {
  if (!PLUGIN_ID_RE.test(id)) return { ok: false, output: `invalid plugin id: ${id}` };
  if (opts.host === 'codex') return codexPluginAction(action, id);
  const scope: PluginScope = opts.scope === 'project' || opts.scope === 'local' ? opts.scope : 'user';
  const args = ['plugin', action, id, '-s', scope, '--json'];
  if (opts.acceptSha && (action === 'install' || action === 'update')) args.push('--accept-command', opts.acceptSha);
  const r = await runCli('claude', args, scope === 'user' ? HOME : opts.projectPath);
  // CLI 的 --json 输出形如 {"command":"update","outcome":"ok"|"failed","message":"…","failureCode":"…"}
  const j = lastJsonLine(r.stdout);
  const human = strip(j?.message ?? j?.error ?? r.stdout) || strip(r.stderr);
  // 市场声明了安装命令：CLI 会把命令和 sha 打出来，要求确认后用 --accept-command 重试
  const sc = j?.shownCommand;
  if (sc?.sha256 && j?.outcome !== 'ok') {
    return { ok: false, output: human, needsConfirm: { command: sc.command ?? sc.display ?? JSON.stringify(sc), sha256: sc.sha256 } };
  }
  const ok = r.code === 0 && j?.outcome !== 'failed';
  return { ok, output: human || (ok ? 'OK' : `exit ${r.code}`) };
}

export async function marketplaceUpdate(host: PluginHost): Promise<PluginActionResult> {
  const r = await runCli(host, ['plugin', 'marketplace', host === 'codex' ? 'upgrade' : 'update'], HOME, 5 * 60_000);
  marketCache.delete(host);
  if (host === 'codex') return { ok: r.code === 0, output: r.code === 0 ? strip(r.stdout) || 'OK' : codexError(r) };
  return { ok: r.code === 0, output: strip(r.stdout) || strip(r.stderr) || (r.code === 0 ? 'OK' : `exit ${r.code}`) };
}

/** 给 Codex 加一个市场源。Codex 认 Claude 的市场格式，所以 anthropics/claude-plugins-official 可以直接加 */
export async function marketplaceAdd(source: string): Promise<PluginActionResult> {
  if (!MARKET_SOURCE_RE.test(source)) return { ok: false, output: `invalid marketplace source: ${source}` };
  const r = await runCli('codex', ['plugin', 'marketplace', 'add', source, '--json'], HOME, 5 * 60_000);
  marketCache.delete('codex');
  if (r.code !== 0) return { ok: false, output: codexError(r) };
  return { ok: true, output: parseJson(r.stdout)?.marketplaceName ?? 'OK' };
}

const marketCache = new Map<PluginHost, { list: MarketPlugin[]; marketplaces: string[] }>();

const toMarketPlugin = (host: PluginHost, a: any, e: MarketplaceEntry | undefined): MarketPlugin => {
  const mkt: string = a.marketplaceName ?? '';
  return {
    host,
    id: a.pluginId ?? `${a.name}@${mkt}`,
    name: a.name,
    marketplace: mkt,
    description: a.description ?? e?.description ?? '',
    category: e?.category ?? '',
    homepage: e?.homepage ?? (typeof e?.source === 'object' ? e.source.url ?? '' : ''),
    author: typeof e?.author === 'string' ? e.author : e?.author?.name ?? '',
    installCount: Number(a.installCount) || 0,
    installed: false,
  };
};

async function loadClaudeMarket(): Promise<{ list: MarketPlugin[]; marketplaces: string[] } | string> {
  const r = await runCli('claude', ['plugin', 'list', '--available', '--json'], HOME, 2 * 60_000);
  const j = lastJsonLine(r.stdout) ?? parseJson(r.stdout);
  if (!j || !Array.isArray(j.available)) return strip(r.stderr) || strip(r.stdout) || `exit ${r.code}`;
  const km = knownMarketplaces();
  const idx = new Map<string, Map<string, MarketplaceEntry>>();
  const list = j.available.map((a: any) => {
    const mkt: string = a.marketplaceName ?? '';
    if (!idx.has(mkt)) idx.set(mkt, km[mkt] ? marketplaceIndex(mkt, km[mkt]) : new Map());
    return toMarketPlugin('claude', a, idx.get(mkt)!.get(a.name));
  });
  return { list, marketplaces: Object.keys(km) };
}

async function loadCodexMarket(): Promise<{ list: MarketPlugin[]; marketplaces: string[] } | string> {
  // 市场的本地目录：用来补描述 / 分类 / 作者（codex 的列表里没有这些）
  const ml = await runCli('codex', ['plugin', 'marketplace', 'list', '--json'], HOME, 60_000);
  const roots = new Map<string, string>();
  for (const m of parseJson(ml.stdout)?.marketplaces ?? []) if (m?.name) roots.set(m.name, m.root ?? '');

  const r = await runCli('codex', ['plugin', 'list', '--available', '--json'], HOME, 2 * 60_000);
  const j = parseJson(r.stdout);
  if (r.code !== 0 || !j) return codexError(r);
  const idx = new Map<string, Map<string, MarketplaceEntry>>();
  const seen = new Set<string>();
  const list: MarketPlugin[] = [];
  for (const a of [...(j.installed ?? []), ...(j.available ?? [])]) {
    if (!a?.name) continue;
    const mkt: string = a.marketplaceName ?? '';
    if (!idx.has(mkt)) idx.set(mkt, roots.get(mkt) ? marketplaceIndexAt(roots.get(mkt)!) : new Map());
    const p = toMarketPlugin('codex', a, idx.get(mkt)!.get(a.name));
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    list.push(p);
  }
  // 远程市场（如内置的 openai-curated）不在 marketplace list 里，从插件上补
  const marketplaces = new Set([...roots.keys(), ...list.map((p) => p.marketplace).filter(Boolean)]);
  return { list, marketplaces: [...marketplaces] };
}

/** 市场里全部可装的插件（CLI 读本地缓存，一两秒） */
export async function marketList(host: PluginHost, refresh: boolean, installedIds: Set<string>): Promise<MarketResult> {
  if (!marketCache.has(host) || refresh) {
    const res = await (host === 'codex' ? loadCodexMarket() : loadClaudeMarket());
    if (typeof res === 'string') return { list: [], error: res, marketplaces: [] };
    res.list.sort((x, y) => y.installCount - x.installCount || x.name.localeCompare(y.name));
    marketCache.set(host, res);
  }
  const c = marketCache.get(host)!;
  return { list: c.list.map((p) => ({ ...p, installed: installedIds.has(p.id) })), error: '', marketplaces: c.marketplaces };
}

/**
 * 把一个 skill 文件夹复制到 ~/.agents/skills/<文件夹名>，Codex 下次启动就能看到。
 * 目标已存在时整个覆盖（界面上会先确认）。
 * Claude 的 `disable-model-invocation: true` 在 Codex 里对应 agents/openai.yaml 的
 * `policy.allow_implicit_invocation: false`，没有这个文件时顺手生成一份。
 */
export function copyToCodex(file: string): PluginActionResult {
  try {
    if (!/SKILL\.md$/i.test(file) || !fs.existsSync(file)) return { ok: false, output: `not a SKILL.md: ${file}` };
    const src = path.dirname(file);
    const name = path.basename(src);
    if (!/^[\w.-]+$/.test(name)) return { ok: false, output: `bad skill folder name: ${name}` };
    const dest = path.join(AGENTS_SKILLS_DIR, name);
    if (normPath(src) === normPath(dest)) return { ok: false, output: 'already in ~/.agents/skills' };
    fs.mkdirSync(AGENTS_SKILLS_DIR, { recursive: true });
    if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(src, dest, { recursive: true, dereference: true });
    const fm = parseFrontmatter(fs.readFileSync(file, 'utf8'));
    const yaml = path.join(dest, 'agents', 'openai.yaml');
    if (/^(true|yes|1)$/i.test(fm['disable-model-invocation'] ?? '') && !fs.existsSync(yaml)) {
      fs.mkdirSync(path.dirname(yaml), { recursive: true });
      fs.writeFileSync(yaml, `# generated by Switchboard from "disable-model-invocation: true"\npolicy:\n  allow_implicit_invocation: false\n`);
    }
    return { ok: true, output: dest };
  } catch (e: any) {
    return { ok: false, output: e.message ?? String(e) };
  }
}

export function readSkillFile(file: string): string {
  if (!/\.md$/i.test(file)) return '';
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e: any) {
    return `(${e.message})`;
  }
}
