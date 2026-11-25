import fs from 'node:fs';
import path from 'node:path';
import type { PluginParts } from '../../common/model';
import { CLAUDE_PLUGINS, countFiles, loadJson } from './places';

/** One plugin as listed in a marketplace.json. */
export interface Listing {
  name: string;
  description?: string;
  category?: string;
  homepage?: string;
  author?: string | { name?: string };
  /** A path inside the marketplace, or a pointer to another repository. */
  source?: string | { source?: string; url?: string; path?: string; ref?: string; sha?: string };
}

export type MarketIndex = Map<string, Listing>;

/** A marketplace Claude Code knows about (plugins/known_marketplaces.json). */
export interface KnownMarket {
  source?: { source?: string; repo?: string; url?: string; path?: string };
  installLocation?: string;
  lastUpdated?: string;
}

/**
 * Listings of the marketplace checked out at `folder`, by plugin name.
 * Claude keeps marketplace.json under .claude-plugin; Codex also accepts .agents/plugins.
 */
export function marketIndex(folder: string): MarketIndex {
  const file =
    loadJson(path.join(folder, '.claude-plugin', 'marketplace.json')) ??
    loadJson(path.join(folder, '.agents', 'plugins', 'marketplace.json'));
  const index: MarketIndex = new Map();
  for (const listing of Array.isArray(file?.plugins) ? file.plugins : []) {
    if (listing?.name) index.set(listing.name, listing);
  }
  return index;
}

export function knownClaudeMarkets(): Record<string, KnownMarket> {
  return loadJson(path.join(CLAUDE_PLUGINS, 'known_marketplaces.json')) ?? {};
}

export function claudeMarketFolder(name: string, market: KnownMarket | undefined): string {
  return market?.installLocation || path.join(CLAUDE_PLUGINS, 'marketplaces', name);
}

/** plugin.json of an installed plugin; native Codex plugins keep theirs under .codex-plugin. */
export function pluginManifest(folder: string): any {
  return (
    loadJson(path.join(folder, '.claude-plugin', 'plugin.json')) ??
    loadJson(path.join(folder, '.codex-plugin', 'plugin.json')) ??
    {}
  );
}

/**
 * What the marketplace currently offers for a listing: a version name and/or a commit.
 * Plugins living inside the marketplace carry a version in their plugin.json; external ones are
 * pinned to a commit and perhaps a tag (branch names say nothing about versions).
 */
export function offered(listing: Listing | undefined, marketFolder: string): { version: string; commit: string } {
  const source = listing?.source;
  if (!source) return { version: '', commit: '' };
  if (typeof source === 'string') {
    return { version: String(pluginManifest(path.join(marketFolder, source)).version ?? ''), commit: '' };
  }
  const tag = source.ref && !/^(main|master|head)$/i.test(source.ref) ? source.ref : '';
  return { version: tag, commit: source.sha ?? '' };
}

export function listingSite(listing: Listing | undefined): string {
  if (listing?.homepage) return listing.homepage;
  return typeof listing?.source === 'object' ? (listing.source.url ?? '') : '';
}

export function listingAuthor(listing: Listing | undefined): string {
  const author = listing?.author;
  return typeof author === 'string' ? author : (author?.name ?? '');
}

export function partsOf(pluginFolder: string, skills: number): PluginParts {
  const has = (...segments: string[]) => fs.existsSync(path.join(pluginFolder, ...segments));
  return {
    skills,
    commands: countFiles(path.join(pluginFolder, 'commands'), '.md'),
    agents: countFiles(path.join(pluginFolder, 'agents'), '.md'),
    hooks: has('hooks', 'hooks.json') || has('hooks.json'),
    mcp: has('.mcp.json'),
  };
}

/** Split "name@marketplace"; an id without @ has no marketplace. */
export function splitPluginId(id: string): { name: string; market: string } {
  const at = id.lastIndexOf('@');
  return at > 0 ? { name: id.slice(0, at), market: id.slice(at + 1) } : { name: id, market: '' };
}
