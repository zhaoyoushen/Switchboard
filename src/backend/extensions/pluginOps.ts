import type { CatalogItem, CatalogPage, Cli, OpOutcome, PluginTarget, PluginVerb, Reach } from '../../common/model';
import { codexFailure, jsonFrom, lastJsonLine, MINUTE, plain, runCli, type CliRun } from './cli';
import {
  claudeMarketFolder,
  knownClaudeMarkets,
  listingAuthor,
  listingSite,
  marketIndex,
  splitPluginId,
  type Listing,
  type MarketIndex,
} from './marketFiles';

// Nothing here edits a settings file: every change is made by the CLI that owns it.

const PLUGIN_ID = /^[\w.-]+(@[\w.-]+)?$/;
/** What `codex plugin marketplace add` takes: owner/repo, or an https git URL. */
const MARKET_SOURCE = /^(?:[\w.-]+\/[\w.-]+|https:\/\/[\w.-]+\/[\w./-]+)$/;

const OK = 'OK';
const failed = (text: string): OpOutcome => ({ ok: false, text });

// ── Catalog (what the marketplaces offer) ───────────────────────────────────

interface Loaded {
  items: CatalogItem[];
  markets: string[];
}

const catalogs = new Map<Cli, Loaded>();

function catalogItem(cli: Cli, raw: any, listing: Listing | undefined): CatalogItem {
  const market = String(raw.marketplaceName ?? '');
  return {
    cli,
    id: raw.pluginId ?? `${raw.name}@${market}`,
    name: raw.name,
    market,
    summary: raw.description ?? listing?.description ?? '',
    category: listing?.category ?? '',
    site: listingSite(listing),
    author: listingAuthor(listing),
    installs: Number(raw.installCount) || 0,
    present: false,
  };
}

/** Looks up marketplace listings, reading each marketplace.json only once. */
function listingLookup(folderOf: (market: string) => string | undefined) {
  const cache = new Map<string, MarketIndex>();
  return (market: string, plugin: string): Listing | undefined => {
    let index = cache.get(market);
    if (!index) {
      const folder = folderOf(market);
      index = folder ? marketIndex(folder) : new Map();
      cache.set(market, index);
    }
    return index.get(plugin);
  };
}

async function loadClaudeCatalog(): Promise<Loaded | string> {
  const run = await runCli('claude', ['plugin', 'list', '--available', '--json'], { timeoutMs: 2 * MINUTE });
  const available = (lastJsonLine(run.out) ?? jsonFrom(run.out))?.available;
  if (!Array.isArray(available)) return plain(run.err) || plain(run.out) || `exit ${run.code}`;

  const markets = knownClaudeMarkets();
  const listing = listingLookup((name) => (markets[name] ? claudeMarketFolder(name, markets[name]) : undefined));
  return {
    items: available.map((raw: any) => catalogItem('claude', raw, listing(String(raw.marketplaceName ?? ''), raw.name))),
    markets: Object.keys(markets),
  };
}

async function loadCodexCatalog(): Promise<Loaded | string> {
  // The plugin list lacks descriptions, categories and authors; those come from the marketplace
  // folders, whose locations `marketplace list` reports.
  const marketRun = await runCli('codex', ['plugin', 'marketplace', 'list', '--json'], { timeoutMs: MINUTE });
  const roots = new Map<string, string>();
  for (const market of jsonFrom(marketRun.out)?.marketplaces ?? []) {
    if (market?.name) roots.set(market.name, market.root ?? '');
  }

  const run = await runCli('codex', ['plugin', 'list', '--available', '--json'], { timeoutMs: 2 * MINUTE });
  const listed = jsonFrom(run.out);
  if (run.code !== 0 || !listed) return codexFailure(run);

  const listing = listingLookup((name) => roots.get(name) || undefined);
  const byId = new Map<string, CatalogItem>();
  for (const raw of [...(listed.installed ?? []), ...(listed.available ?? [])]) {
    if (!raw?.name) continue;
    const item = catalogItem('codex', raw, listing(String(raw.marketplaceName ?? ''), raw.name));
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  const items = [...byId.values()];
  // Remote marketplaces (the built-in openai-curated, for one) are missing from `marketplace list`.
  const markets = new Set(roots.keys());
  for (const item of items) if (item.market) markets.add(item.market);
  return { items, markets: [...markets] };
}

/**
 * Every plugin a CLI's marketplaces offer, most installed first. The CLI answers from its local
 * copy of the marketplaces (a second or two); the result is kept until `fresh` is asked for.
 */
export async function catalog(cli: Cli, fresh: boolean, installed: ReadonlySet<string>): Promise<CatalogPage> {
  let loaded = fresh ? undefined : catalogs.get(cli);
  if (!loaded) {
    const result = await (cli === 'codex' ? loadCodexCatalog() : loadClaudeCatalog());
    if (typeof result === 'string') return { items: [], failure: result, markets: [] };
    result.items.sort((a, b) => b.installs - a.installs || a.name.localeCompare(b.name));
    catalogs.set(cli, result);
    loaded = result;
  }
  return {
    items: loaded.items.map((item) => ({ ...item, present: installed.has(item.id) })),
    failure: '',
    markets: loaded.markets,
  };
}

// ── Marketplaces ────────────────────────────────────────────────────────────

/** Re-fetch the marketplaces of a CLI. */
export async function syncMarkets(cli: Cli): Promise<OpOutcome> {
  const verb = cli === 'codex' ? 'upgrade' : 'update';
  const run = await runCli(cli, ['plugin', 'marketplace', verb], { timeoutMs: 5 * MINUTE });
  catalogs.delete(cli);
  const ok = run.code === 0;
  if (cli === 'codex') return { ok, text: ok ? plain(run.out) || OK : codexFailure(run) };
  return { ok, text: plain(run.out) || plain(run.err) || (ok ? OK : `exit ${run.code}`) };
}

/**
 * Register a marketplace with Codex. Codex understands Claude's marketplace format, so
 * anthropics/claude-plugins-official can be added unchanged.
 */
export async function addCodexMarket(source: string): Promise<OpOutcome> {
  if (!MARKET_SOURCE.test(source)) return failed(`invalid marketplace source: ${source}`);
  const run = await runCli('codex', ['plugin', 'marketplace', 'add', source, '--json'], { timeoutMs: 5 * MINUTE });
  catalogs.delete('codex');
  if (run.code !== 0) return failed(codexFailure(run));
  return { ok: true, text: jsonFrom(run.out)?.marketplaceName ?? OK };
}

// ── Install / update / uninstall / enable / disable ─────────────────────────

async function codexPlugin(verb: PluginVerb, id: string): Promise<OpOutcome> {
  if (verb === 'enable' || verb === 'disable') {
    // There is no such sub-command; it is done from /plugins inside the Codex TUI.
    return failed('Codex: use /plugins inside codex to enable or disable a plugin');
  }
  if (verb === 'update') {
    // No dedicated update either: refresh the plugin's marketplace, then add it again.
    const refresh = await runCli('codex', ['plugin', 'marketplace', 'upgrade', splitPluginId(id).market], { timeoutMs: 5 * MINUTE });
    catalogs.delete('codex');
    if (refresh.code !== 0) return failed(codexFailure(refresh));
  }
  const run = await runCli('codex', ['plugin', verb === 'uninstall' ? 'remove' : 'add', id, '--json']);
  if (run.code !== 0) return failed(codexFailure(run));
  const report = jsonFrom(run.out);
  return { ok: true, text: report?.version ? `${report.name ?? id} ${report.version}` : OK };
}

/** `claude plugin <verb> … --json` prints {"outcome":"ok"|"failed","message":…,"shownCommand":…}. */
function readClaudeReport(run: CliRun): OpOutcome {
  const report = lastJsonLine(run.out);
  const text = plain(String(report?.message ?? report?.error ?? run.out)) || plain(run.err);

  // A marketplace may declare a command to run on install. The CLI then stops, shows the command
  // with its digest, and expects a second attempt carrying --accept-command <digest>.
  const shown = report?.shownCommand;
  if (shown?.sha256 && report?.outcome !== 'ok') {
    const command = shown.command ?? shown.display ?? JSON.stringify(shown);
    return { ok: false, text, approval: { command, digest: shown.sha256 } };
  }
  const ok = run.code === 0 && report?.outcome !== 'failed';
  return { ok, text: text || (ok ? OK : `exit ${run.code}`) };
}

export async function pluginOp(verb: PluginVerb, id: string, target: PluginTarget): Promise<OpOutcome> {
  if (!PLUGIN_ID.test(id)) return failed(`invalid plugin id: ${id}`);
  if (target?.cli === 'codex') return codexPlugin(verb, id);

  const reach: Reach = target?.reach === 'project' || target?.reach === 'local' ? target.reach : 'user';
  const args = ['plugin', verb, id, '-s', reach, '--json'];
  if (target?.approved && (verb === 'install' || verb === 'update')) args.push('--accept-command', target.approved);
  // project / local installs are relative to the project the CLI runs in
  return readClaudeReport(await runCli('claude', args, { cwd: reach === 'user' ? undefined : target.project }));
}
