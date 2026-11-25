import fs from 'node:fs';
import path from 'node:path';
import type { Inventory, PluginEntry, SkillEntry } from '../../common/model';
import { listingSite, marketIndex, offered, partsOf, pluginManifest } from './marketFiles';
import { childFolders, CODEX_HOME, CODEX_MARKET_CLONES, CODEX_PLUGIN_CACHE, CODEX_SKILL_FOLDERS, isFolder, loadText } from './places';
import { pluginSkills, skillsUnder } from './skillFiles';

interface CodexConfig {
  /** plugin id → enabled */
  plugins: Map<string, boolean>;
  /** marketplace name → source */
  markets: Map<string, string>;
}

const unquoted = (value: string) => value.replace(/^(["'])(.*)\1$/, '$2');

/**
 * Pick two kinds of tables out of ~/.codex/config.toml:
 *
 *   [plugins."name@market"]      [marketplaces.name]
 *   enabled = false              source = "owner/repo"
 *
 * Just enough TOML for that; the file is only ever changed by the codex CLI.
 */
function readCodexConfig(): CodexConfig {
  const config: CodexConfig = { plugins: new Map(), markets: new Map() };
  const source = loadText(path.join(CODEX_HOME, 'config.toml'));
  if (source === undefined) return config;

  let assign: ((key: string, value: string) => void) | null = null;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();

    if (line.startsWith('[') && line.endsWith(']')) {
      const table = line.slice(1, -1);
      const plugin = /^plugins\."([^"]+)"$/.exec(table)?.[1];
      const market = /^marketplaces\.(?:"([^"]+)"|([\w-]+))$/.exec(table);
      if (plugin) {
        if (!config.plugins.has(plugin)) config.plugins.set(plugin, true);
        assign = (key, value) => {
          if (key === 'enabled') config.plugins.set(plugin, value !== 'false');
        };
      } else if (market) {
        const name = market[1] ?? market[2];
        if (!config.markets.has(name)) config.markets.set(name, '');
        assign = (key, value) => {
          if (key === 'source') config.markets.set(name, unquoted(value));
        };
      } else {
        assign = null;
      }
      continue;
    }

    const pair = /^([\w-]+)\s*=\s*(.+?)\s*(?:#.*)?$/.exec(line);
    if (pair && assign) assign(pair[1], pair[2]);
  }
  return config;
}

/** Git marketplaces are cloned under .tmp/marketplaces; a local one is used where it sits. */
function codexMarketFolder(name: string, source: string): string {
  const clone = path.join(CODEX_MARKET_CLONES, name);
  if (isFolder(clone)) return clone;
  return source && isFolder(source) ? source : clone;
}

function newestFolder(folders: string[]): string | undefined {
  let newest: { folder: string; touched: number } | undefined;
  for (const folder of folders) {
    const touched = fs.statSync(folder).mtimeMs;
    if (!newest || touched > newest.touched) newest = { folder, touched };
  }
  return newest?.folder;
}

function scanCodexPlugins(): { skills: SkillEntry[]; plugins: PluginEntry[] } {
  const skills: SkillEntry[] = [];
  const plugins: PluginEntry[] = [];
  const config = readCodexConfig();

  for (const marketCache of childFolders(CODEX_PLUGIN_CACHE)) {
    const market = path.basename(marketCache);
    const marketFolder = codexMarketFolder(market, config.markets.get(market) ?? '');
    const index = marketIndex(marketFolder);

    for (const pluginCache of childFolders(marketCache)) {
      // every installed version has its own folder; the most recent one is in use
      const folder = newestFolder(childFolders(pluginCache));
      if (!folder) continue;

      const name = path.basename(pluginCache);
      const id = `${name}@${market}`;
      const manifest = pluginManifest(folder);
      const listing = index.get(name);
      const version = String(manifest.version || path.basename(folder));
      // Codex does not record which commit it installed, so only version names can be compared.
      const latest = offered(listing, marketFolder).version;
      const stamp = fs.statSync(folder);

      const bundled = pluginSkills(folder, { plugin: { id, cli: 'codex' }, mirrored: false });
      skills.push(...bundled);
      plugins.push({
        cli: 'codex',
        id,
        name,
        market,
        version,
        reach: 'user',
        active: config.plugins.get(id) ?? true,
        folder,
        installedAt: stamp.birthtime.toISOString(),
        updatedAt: stamp.mtime.toISOString(),
        summary: manifest.description || listing?.description || '',
        site: manifest.homepage || listingSite(listing),
        upgrade: latest && latest !== version ? latest : null,
        parts: partsOf(folder, bundled.length),
      });
    }
  }
  return { skills, plugins };
}

/** Codex plugins, plus Codex's own skill folders (personal and per project), which are only displayed. */
export function scanCodex(projects: string[]): Pick<Inventory, 'skills' | 'plugins'> {
  let found: { skills: SkillEntry[]; plugins: PluginEntry[] } = { skills: [], plugins: [] };
  try {
    found = scanCodexPlugins();
  } catch {
    // a cache layout we do not recognise: behave as if nothing were installed
  }

  const loose: SkillEntry[] = [];
  for (const folder of CODEX_SKILL_FOLDERS) loose.push(...skillsUnder(folder, 'codex'));
  for (const project of projects) loose.push(...skillsUnder(path.join(project, '.agents', 'skills'), 'codex', { project }));

  return { skills: [...found.skills, ...loose], plugins: found.plugins };
}
