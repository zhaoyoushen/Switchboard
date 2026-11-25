import path from 'node:path';
import type { Inventory, PluginEntry, Reach, SkillEntry } from '../../common/model';
import {
  claudeMarketFolder,
  knownClaudeMarkets,
  listingSite,
  marketIndex,
  offered,
  partsOf,
  pluginManifest,
  splitPluginId,
  type MarketIndex,
} from './marketFiles';
import { childFolders, CLAUDE_HOME, CLAUDE_PLUGINS, CLOUD_SKILLS, loadJson, PERSONAL_SKILLS } from './places';
import { describeSkill, pluginSkills, skillsUnder } from './skillFiles';

/** The two switches Switchboard reads from a Claude settings file. Nothing is ever written to them. */
interface Switches {
  plugins: Record<string, boolean>;
  skills: Record<string, string>;
}

/** Reads settings files at most once per scan. */
class SettingsReader {
  private readonly seen = new Map<string, Switches>();

  read(file: string): Switches {
    let switches = this.seen.get(file);
    if (!switches) {
      const json = loadJson(file) ?? {};
      switches = { plugins: json.enabledPlugins ?? {}, skills: json.skillOverrides ?? {} };
      this.seen.set(file, switches);
    }
    return switches;
  }

  user() {
    return this.read(path.join(CLAUDE_HOME, 'settings.json'));
  }

  shared(project: string) {
    return this.read(path.join(project, '.claude', 'settings.json'));
  }

  local(project: string) {
    return this.read(path.join(project, '.claude', 'settings.local.json'));
  }

  /** Every layer that applies inside `project` (or just the user layer). */
  layers(project?: string): Switches[] {
    return project ? [this.user(), this.shared(project), this.local(project)] : [this.user()];
  }
}

/** A skill is off when any applicable settings layer says so, under any of the names it goes by. */
function isMuted(layers: Switches[], ...names: string[]): boolean {
  return layers.some((layer) => names.some((name) => layer.skills[name] === 'off'));
}

function reachOf(raw: unknown): Reach {
  return raw === 'project' || raw === 'local' ? raw : 'user';
}

/** Everything Claude Code has on this machine: skills from all sources and installed plugins. */
export function scanClaude(projects: string[]): Pick<Inventory, 'skills' | 'plugins' | 'sources'> {
  const settings = new SettingsReader();
  const skills: SkillEntry[] = [];
  const plugins: PluginEntry[] = [];

  for (const project of projects) {
    const layers = settings.layers(project);
    for (const skill of skillsUnder(path.join(project, '.claude', 'skills'), 'project', { project })) {
      skill.muted = isMuted(layers, skill.name);
      skills.push(skill);
    }
  }

  for (const skill of skillsUnder(PERSONAL_SKILLS, 'personal')) {
    skill.muted = isMuted(settings.layers(), skill.name);
    skills.push(skill);
  }

  // Installed plugins. One id can be installed several times (different scopes / projects).
  const markets = knownClaudeMarkets();
  const indexes = new Map<string, MarketIndex>();
  const indexFor = (market: string) => {
    let index = indexes.get(market);
    if (!index) {
      index = markets[market] ? marketIndex(claudeMarketFolder(market, markets[market])) : new Map();
      indexes.set(market, index);
    }
    return index;
  };

  const registry = loadJson(path.join(CLAUDE_PLUGINS, 'installed_plugins.json'))?.plugins ?? {};
  for (const [id, record] of Object.entries<any>(registry)) {
    for (const install of Array.isArray(record) ? record : [record]) {
      if (!install || typeof install !== 'object') continue;
      const { name, market } = splitPluginId(id);
      const reach = reachOf(install.scope);
      const project: string | undefined = install.projectPath || undefined;
      const folder: string = install.installPath || '';

      // Enabled unless the settings file of the install's own scope says otherwise.
      const owner =
        reach === 'user' || !project ? settings.user() : reach === 'project' ? settings.shared(project) : settings.local(project);
      const active = owner.plugins[id] ?? true;

      const manifest = pluginManifest(folder);
      const listing = indexFor(market).get(name);
      const latest = offered(listing, claudeMarketFolder(market, markets[market]));
      const version = String(install.version || manifest.version || '');
      const outdated = latest.commit
        ? !!install.gitCommitSha && install.gitCommitSha !== latest.commit
        : !!latest.version && latest.version !== version;

      const layers = settings.layers(project);
      const bundled = pluginSkills(folder, { plugin: { id, cli: 'claude' } });
      for (const skill of bundled) skill.muted = isMuted(layers, skill.name, `${name}:${skill.name}`);
      skills.push(...bundled);

      plugins.push({
        cli: 'claude',
        id,
        name,
        market,
        version,
        reach,
        project,
        active,
        folder,
        installedAt: install.installedAt ?? '',
        updatedAt: install.lastUpdated ?? '',
        summary: manifest.description || listing?.description || '',
        site: manifest.homepage || listingSite(listing),
        upgrade: outdated ? latest.version || latest.commit.slice(0, 7) : null,
        parts: partsOf(folder, bundled.length),
      });
    }
  }

  // Skills synced from claude.ai: one folder per account, with a manifest that may carry descriptions.
  for (const account of childFolders(CLOUD_SKILLS)) {
    const listed = new Map<string, any>();
    for (const item of loadJson(path.join(account, 'manifest.json'))?.skills ?? []) {
      listed.set(item?.skillId ?? item?.name, item);
    }
    for (const folder of childFolders(account)) {
      const skill = describeSkill(folder, 'cloud');
      if (!skill) continue;
      skill.summary ||= listed.get(path.basename(folder))?.description ?? '';
      skills.push(skill);
    }
  }

  const sources = Object.entries(markets).map(([name, market]) => ({
    name,
    from: market.source?.repo || market.source?.url || market.source?.path || market.source?.source || '',
    refreshed: market.lastUpdated ?? '',
  }));
  return { skills, plugins, sources };
}
