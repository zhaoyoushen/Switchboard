import { CLIS, pluginKey, type Cli, type Inventory, type PluginEntry, type PluginVerb, type Reach, type SessionView } from '../../common/model';
import { backend, confirmed, t } from '../app';
import { byId } from '../dom';
import { MarketPage } from './marketPage';
import { PluginsPage } from './pluginsPage';
import { CLI_LABEL, type Page } from './shared';
import { SkillsPage } from './skillsPage';

export type ExtTab = 'skills' | 'plugins' | 'market';
export type Tone = '' | 'good' | 'bad' | 'busy';

export interface PanelHost {
  sessions(): SessionView[];
  reboot(sessionId: string): Promise<void>;
}

/**
 * The Skills & Plugins dialog. It owns what the three pages share — the inventory, the search box,
 * the status line, the busy flag and the "restart sessions" reminder — and runs plugin operations.
 */
export class ExtPanel {
  inventory: Inventory | null = null;
  busy = false;

  private readonly dialog = byId<HTMLDialogElement>('ext-dlg');
  private readonly search = byId<HTMLInputElement>('ext-search');
  private readonly statusLine = byId('ext-status');
  private readonly tabs = [...byId('ext-tabs').querySelectorAll<HTMLButtonElement>('button')];
  private readonly sections = [...this.dialog.querySelectorAll<HTMLElement>('.ext-page')];
  private readonly pages: Record<ExtTab, Page>;
  private readonly skills: SkillsPage;
  private readonly plugins: PluginsPage;
  private readonly market: MarketPage;
  private tab: ExtTab = 'skills';
  /** CLIs whose plugins changed since their sessions started. */
  private readonly stale = new Set<Cli>();

  constructor(private readonly host: PanelHost) {
    this.skills = new SkillsPage(this);
    this.plugins = new PluginsPage(this);
    this.market = new MarketPage(this);
    this.pages = { skills: this.skills, plugins: this.plugins, market: this.market };

    for (const button of this.tabs) button.addEventListener('click', () => this.show(button.dataset.tab as ExtTab));
    byId('ext-close').addEventListener('click', () => this.dialog.close());
    byId('ext-rescan').addEventListener('click', () => void (this.tab === 'market' ? this.market.load(true) : this.rescan()));
    byId('ext-reboot-all').addEventListener('click', () => void this.rebootStale());
    this.search.addEventListener('input', () => {
      this.pages[this.tab].searched?.();
      this.draw();
    });
  }

  /** Open on the tab used last. */
  async open() {
    this.skills.forgetPlugin(); // a filter left from last time would make skills look missing
    if (!this.dialog.open) this.dialog.showModal();
    this.show(this.tab);
    await this.rescan();
    this.search.focus();
  }

  show(tab: ExtTab) {
    this.tab = tab;
    for (const button of this.tabs) button.classList.toggle('on', button.dataset.tab === tab);
    for (const section of this.sections) section.hidden = section.dataset.page !== tab;
    if (tab === 'market') this.market.entered();
    else this.draw();
  }

  /** Go to another tab to look at one thing. The search box is shared and could hide it, so clear it. */
  private jump(tab: ExtTab) {
    this.search.value = '';
    this.market.searched();
    this.show(tab);
  }

  showSkillsOf(plugin: PluginEntry) {
    this.skills.onlyPlugin(pluginKey(plugin.cli, plugin.id));
    this.jump('skills');
  }

  showPlugin(key: string) {
    this.plugins.spotlight(key);
    this.jump('plugins');
  }

  showMarket() {
    this.show('market');
  }

  draw() {
    this.pages[this.tab].draw();
  }

  // ── Shared facts ──

  query() {
    return this.search.value.trim().toLowerCase();
  }

  cliPath(cli: Cli): string {
    return this.inventory?.cliPaths[cli] ?? '';
  }

  plugin(key: string): PluginEntry | undefined {
    return this.inventory?.plugins.find((entry) => pluginKey(entry.cli, entry.id) === key);
  }

  status(text: string, tone: Tone = '') {
    this.statusLine.textContent = text;
    this.statusLine.dataset.tone = tone;
  }

  /**
   * While an operation runs, the buttons that would start another are disabled. Buttons marked with
   * a CLI (data-cli) stay disabled afterwards when that CLI is not installed.
   */
  setBusy(busy: boolean) {
    this.busy = busy;
    for (const button of this.dialog.querySelectorAll<HTMLButtonElement>('.row button, #market-sync, #market-add-official')) {
      const cli = button.dataset.cli as Cli | undefined;
      button.disabled = busy || (cli !== undefined && !this.cliPath(cli));
    }
  }

  /** Read the machine's skills and plugins again and redraw. */
  async rescan() {
    this.inventory = await backend.call('ext.inventory');

    const found = CLIS.filter((cli) => this.cliPath(cli));
    const summary = found.length
      ? found.map((cli) => t('ext.cliAt', { name: cli, path: this.cliPath(cli) })).join('   ·   ')
      : t('ext.noCli');
    for (const line of this.dialog.querySelectorAll<HTMLElement>('.cli-line')) {
      line.textContent = line.title = summary;
      line.classList.toggle('warn', found.length === 0);
    }

    this.market.inventoryChanged();
    this.draw();
    this.remindReboot();
  }

  // ── Plugin operations ──

  async run(verb: PluginVerb, plugin: { cli: Cli; id: string; name: string }, reach: Reach, project?: string, approved?: string): Promise<void> {
    if (this.busy) return;
    const { cli, id, name } = plugin;
    if (verb === 'uninstall' && !approved && !(await confirmed(t('ext.confirmUninstall', { name })))) return;

    const verbName = t(`ext.verb.${verb}`);
    this.setBusy(true);
    this.status(t('ext.doing', { verb: verbName, name }), 'busy');
    const outcome = await backend.call('ext.plugin', verb, id, { cli, reach, project, approved });
    this.setBusy(false);

    if (outcome.approval) {
      // the marketplace wants to run a command: show it, and repeat with its digest if the user agrees
      const { command, digest } = outcome.approval;
      if (await confirmed(t('ext.confirmCommand', { name, cmd: command }))) return this.run(verb, plugin, reach, project, digest);
      this.status('');
      return;
    }
    if (outcome.ok) {
      const detail = outcome.text && outcome.text !== 'OK' ? `\n${outcome.text}` : '';
      this.status(t('ext.did', { verb: verbName, name }) + detail, 'good');
      this.stale.add(cli);
    } else {
      this.status(t('ext.failed', { verb: verbName, name, why: outcome.text }), 'bad');
    }
    await this.rescan();
  }

  // ── "Restart to pick up the change" ──

  /** Running sessions of a CLI whose plugins changed. Stock agents use the CLI's name as their id. */
  private staleSessions(): SessionView[] {
    return this.host.sessions().filter((view) => view.phase !== 'ended' && this.stale.has(view.agent as Cli));
  }

  private staleNames() {
    return [...this.stale].map((cli) => CLI_LABEL[cli]).join(' / ');
  }

  private remindReboot() {
    const count = this.staleSessions().length;
    byId('ext-reboot').hidden = count === 0;
    if (count) byId('ext-reboot-text').textContent = t('ext.rebootHint', { n: count, who: this.staleNames() });
  }

  private async rebootStale() {
    const sessions = this.staleSessions();
    if (!sessions.length || !(await confirmed(t('ext.confirmReboot', { n: sessions.length, who: this.staleNames() })))) return;
    await Promise.all(sessions.map((view) => this.host.reboot(view.id)));
    this.stale.clear();
    this.remindReboot();
  }
}
