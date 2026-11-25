import { pluginKey, type CatalogItem, type Cli, type Reach } from '../../common/model';
import { backend, t } from '../app';
import { byId, fillSelect, make, option } from '../dom';
import type { ExtPanel } from './panel';
import { foldedText, matches, type Page } from './shared';

/** Claude's official marketplace. Codex reads the same format, so it can be registered there as is. */
const OFFICIAL = { name: 'claude-plugins-official', source: 'anthropics/claude-plugins-official' };

/** The official marketplace alone lists thousands of plugins, hence the paging. */
const PER_PAGE = 100;

function shortCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** What the marketplaces of one CLI offer, with search, paging and install. */
export class MarketPage implements Page {
  private readonly rows = byId('market-rows');
  private readonly range = byId('market-range');
  private readonly pager = byId('market-pager');
  private readonly pageLabel = byId('market-page');
  private readonly previous = byId<HTMLButtonElement>('market-prev');
  private readonly next = byId<HTMLButtonElement>('market-next');
  private readonly cliChoice = byId<HTMLSelectElement>('market-cli');
  private readonly reachChoice = byId<HTMLSelectElement>('market-reach');
  private readonly projectChoice = byId<HTMLSelectElement>('market-project');
  private readonly addOfficial = byId<HTMLButtonElement>('market-add-official');

  /** Whose marketplace is shown. Starts as Claude unless only Codex is installed. */
  private cli: Cli = 'claude';
  private cliSettled = false;
  /** null while nothing has been loaded (or loading failed, see `failure`). */
  private items: CatalogItem[] | null = null;
  private failure = '';
  private markets: string[] = [];
  private page = 0;

  constructor(private readonly panel: ExtPanel) {
    this.cliChoice.addEventListener('change', () => this.useCli(this.cliChoice.value as Cli));
    this.reachChoice.addEventListener('change', () => this.syncTools());
    this.previous.addEventListener('click', () => this.turnTo(this.page - 1));
    this.next.addEventListener('click', () => this.turnTo(this.page + 1));
    byId('market-sync').addEventListener('click', () => void this.syncMarkets());
    this.addOfficial.addEventListener('click', () => void this.registerOfficial());
  }

  /** The tab was opened. */
  entered() {
    if (this.items === null && !this.failure) void this.load(false);
    else this.draw();
  }

  searched() {
    this.page = 0;
  }

  /** A new inventory arrived: installed flags, the project list and the default CLI may change. */
  inventoryChanged() {
    const inventory = this.panel.inventory;
    if (!inventory) return;
    if (!this.cliSettled && (inventory.cliPaths.claude || inventory.cliPaths.codex)) {
      this.cliSettled = true;
      if (!inventory.cliPaths.claude) this.useCli('codex');
    }
    fillSelect(this.projectChoice, inventory.projects.map((project) => option(project, project)));
    this.items = this.items?.map((item) => ({ ...item, present: !!this.panel.plugin(pluginKey(item.cli, item.id)) })) ?? null;
    this.syncTools();
  }

  async load(fresh: boolean) {
    this.items = null;
    this.failure = '';
    this.draw();
    const asked = this.cli;
    const result = await backend.call('ext.catalog', asked, fresh);
    if (asked !== this.cli) return; // the user switched CLI while this was loading
    if (result.failure) this.failure = result.failure;
    else this.items = result.items;
    this.markets = result.markets;
    this.syncTools();
    this.draw();
  }

  draw() {
    const panel = this.panel;
    this.rows.replaceChildren();
    this.range.textContent = '';
    this.pager.hidden = true;
    const say = (text: string) => this.rows.append(make('div', { class: 'ext-empty', text }));

    if (panel.inventory && !panel.cliPath(this.cli)) return say(t('ext.cliMissing', { name: this.cli }));
    if (this.failure) return say(t('ext.marketError', { why: this.failure }));
    if (this.items === null) return say(t('ext.loading'));
    // Codex comes without any marketplace; the toolbar offers to add one.
    if (!this.items.length && this.cli === 'codex') return say(t('ext.codexNoMarket'));

    const query = panel.query();
    const hits = this.items.filter((item) => matches(query, item.name, item.summary, item.category, item.author, item.market));
    if (!hits.length) return say(t('ext.nothing'));

    const pages = Math.ceil(hits.length / PER_PAGE);
    this.page = Math.min(Math.max(this.page, 0), pages - 1);
    const first = this.page * PER_PAGE;
    const shown = hits.slice(first, first + PER_PAGE);
    const position = t('ext.page', { p: this.page + 1, n: pages });
    const atStart = this.page === 0;
    const atEnd = this.page === pages - 1;

    this.range.textContent = t('ext.range', { from: first + 1, to: first + shown.length, total: hits.length });
    this.pager.hidden = pages < 2;
    this.pageLabel.textContent = position;
    this.previous.disabled = atStart;
    this.next.disabled = atEnd;

    this.rows.append(...shown.map((item) => this.row(item)));
    if (pages > 1) {
      // the same pager again under the list, to save scrolling back up
      const back = make('button', { text: `‹ ${t('ext.prev')}`, click: () => this.turnTo(this.page - 1) });
      const forth = make('button', { text: `${t('ext.next')} ›`, click: () => this.turnTo(this.page + 1) });
      back.disabled = atStart;
      forth.disabled = atEnd;
      this.rows.append(make('div', { class: 'ext-empty' }, back, make('span', { class: 'faint', text: `  ${position}  ` }), forth));
    }
  }

  private row(item: CatalogItem): HTMLElement {
    const panel = this.panel;
    const name = make('div', { class: 'row-name', text: item.name }, item.category && make('span', { class: 'chip', text: item.category }));

    // marketplace · author · installs (Codex reports no install counts: leave that part out)
    const facts = [item.market, item.author, item.installs ? t('ext.installs', { n: shortCount(item.installs) }) : ''].filter(Boolean);
    const meta = make('div', { class: 'row-meta' });
    facts.forEach((fact, n) => meta.append(n ? ' · ' : '', make('span', { class: 'nobr', text: fact })));
    name.append(meta);

    const acts = make('div', { class: 'row-acts' });
    if (item.site) {
      const link = make('a', { text: t('ext.site') });
      link.href = item.site;
      link.target = '_blank';
      acts.append(link);
    }
    if (item.present) {
      acts.append(
        make('span', {
          class: 'chip good jump',
          text: t('ext.installed'),
          click: () => panel.showPlugin(pluginKey(item.cli, item.id)),
        }),
      );
    } else {
      const install = make('button', { class: 'accent', text: t('ext.install'), click: () => this.install(item) });
      install.dataset.cli = item.cli;
      install.disabled = panel.busy || !panel.cliPath(item.cli);
      acts.append(install);
    }
    return make('div', { class: 'row' }, name, foldedText(item.summary), acts);
  }

  private install(item: CatalogItem) {
    // Codex only installs for the whole user account.
    const reach: Reach = item.cli === 'codex' ? 'user' : (this.reachChoice.value as Reach);
    const project = reach === 'user' ? undefined : this.projectChoice.value;
    if (reach !== 'user' && !project) return this.panel.status(t('ext.needProject'), 'bad');
    void this.panel.run('install', item, reach, project);
  }

  private turnTo(page: number) {
    this.page = page;
    this.draw();
    this.rows.scrollTop = 0;
  }

  /** Each CLI has its own marketplaces, so switching means loading again. */
  private useCli(cli: Cli) {
    this.cli = cli;
    this.cliSettled = true;
    this.cliChoice.value = cli;
    this.items = null;
    this.failure = '';
    this.markets = [];
    this.page = 0;
    this.syncTools();
    if (!byId('ext-dlg').querySelector<HTMLElement>('[data-page="market"]')!.hidden) void this.load(false);
  }

  private syncTools() {
    const codex = this.cli === 'codex';
    byId('market-reach-box').hidden = codex;
    byId('market-project-box').hidden = codex || this.reachChoice.value === 'user';
    const canAdd = codex && this.items !== null && !!this.panel.cliPath('codex') && !this.markets.includes(OFFICIAL.name);
    this.addOfficial.hidden = !canAdd;
  }

  /** Run something that changes the marketplaces, then reload everything that depends on them. */
  private async changeMarkets(announce: string, work: () => Promise<{ text: string; tone: 'good' | 'bad' }>) {
    const panel = this.panel;
    if (panel.busy) return;
    panel.setBusy(true);
    panel.status(announce, 'busy');
    const { text, tone } = await work();
    panel.setBusy(false);
    panel.status(text, tone);
    await this.load(true);
    await panel.rescan();
  }

  private syncMarkets() {
    return this.changeMarkets(t('ext.syncing'), async () => {
      const outcome = await backend.call('ext.syncMarkets', this.cli);
      return outcome.ok ? { text: t('ext.synced'), tone: 'good' } : { text: outcome.text, tone: 'bad' };
    });
  }

  private registerOfficial() {
    return this.changeMarkets(t('ext.adding', { source: OFFICIAL.source }), async () => {
      const outcome = await backend.call('ext.addMarket', OFFICIAL.source);
      return outcome.ok
        ? { text: t('ext.added', { name: outcome.text }), tone: 'good' }
        : { text: t('ext.addFailed', { why: outcome.text }), tone: 'bad' };
    });
  }
}
