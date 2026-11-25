import { pluginKey, type PluginEntry, type PluginVerb } from '../../common/model';
import { backend, t } from '../app';
import { byId, make } from '../dom';
import type { ExtPanel } from './panel';
import { CLI_LABEL, foldedText, matches, type Page } from './shared';

const FLASH_MS = 2500;

/** Installed plugins: one row each, with the operations that apply. */
export class PluginsPage implements Page {
  private readonly rows = byId('plugin-rows');
  private readonly tally = byId('plugin-tally');
  private readonly reach = byId<HTMLSelectElement>('plugin-reach');
  /** A plugin key to scroll to and flash on the next draw. */
  private wanted = '';

  constructor(private readonly panel: ExtPanel) {
    this.reach.addEventListener('change', () => this.draw());
    byId('plugin-to-market').addEventListener('click', () => panel.showMarket());
  }

  spotlight(key: string) {
    this.wanted = key;
  }

  draw() {
    const inventory = this.panel.inventory;
    this.rows.replaceChildren();
    this.tally.textContent = '';
    if (!inventory) return;

    const empty = (text: string) => this.rows.append(make('div', { class: 'ext-empty', text }));
    const sources = inventory.sources.length
      ? t('ext.sources', { list: inventory.sources.map((source) => `${source.name} (${source.from})`).join(', ') })
      : '';

    const installed = inventory.plugins;
    if (!installed.length) {
      this.tally.textContent = sources;
      return empty(t('ext.noPlugins'));
    }
    const outdated = installed.filter((plugin) => plugin.upgrade !== null).length;
    const counts = t('ext.pluginTally', { n: installed.length, u: outdated });
    this.tally.textContent = this.tally.title = sources ? `${counts}   ·   ${sources}` : counts;

    // Never let the scope filter hide the plugin the user was sent here to see.
    const target = this.wanted ? this.panel.plugin(this.wanted) : undefined;
    if (target && this.reach.value !== 'any' && target.reach !== this.reach.value) this.reach.value = 'any';

    const reach = this.reach.value;
    const query = this.panel.query();
    const listed = installed
      .filter((plugin) => reach === 'any' || plugin.reach === reach)
      .filter((plugin) => matches(query, plugin.name, plugin.summary, plugin.market, plugin.id, plugin.cli))
      // those with an update first, then by name
      .sort((a, b) => Number(b.upgrade !== null) - Number(a.upgrade !== null) || a.name.localeCompare(b.name));
    if (!listed.length) return empty(t('ext.nothing'));

    let flash: HTMLElement | undefined;
    for (const plugin of listed) {
      const row = this.row(plugin);
      if (pluginKey(plugin.cli, plugin.id) === this.wanted) flash = row;
      this.rows.append(row);
    }
    this.wanted = '';
    if (flash) {
      const row = flash;
      row.classList.add('flash');
      row.scrollIntoView({ block: 'center' });
      setTimeout(() => row.classList.remove('flash'), FLASH_MS);
    }
  }

  private row(plugin: PluginEntry): HTMLElement {
    const panel = this.panel;
    const { parts } = plugin;

    // Left: name, owning CLI, state, then version · marketplace and the scope
    const where = t(`ext.reachShort.${plugin.reach}`) + (plugin.project ? ` · ${plugin.project}` : '');
    const name = make(
      'div',
      { class: 'row-name', text: plugin.name },
      make('span', { class: `chip cli-${plugin.cli}`, text: CLI_LABEL[plugin.cli] }),
      make('span', { class: plugin.active ? 'chip good' : 'chip warn', text: t(plugin.active ? 'ext.active' : 'ext.inactive') }),
      plugin.upgrade !== null && make('span', { class: 'chip hot', text: t('ext.updateTo', { v: plugin.upgrade || '?' }) }),
      make(
        'div',
        { class: 'row-meta' },
        make('span', { class: 'nobr', text: `v${plugin.version || '?'}` }),
        ' · ',
        make('span', { class: 'nobr', text: plugin.market }),
      ),
      make('div', { class: 'row-meta clip', text: where, tip: where }),
    );

    // Middle: description and what the plugin contains
    const contents = make('div', { class: 'row-parts' });
    const skillCount = t('ext.nSkills', { n: parts.skills });
    contents.append(
      parts.skills
        ? make('span', { class: 'jump', text: skillCount, tip: t('ext.nSkillsTip'), click: () => panel.showSkillsOf(plugin) })
        : make('span', { text: skillCount }),
    );
    const others = [
      parts.commands && t('ext.nCommands', { n: parts.commands }),
      parts.agents && t('ext.nAgents', { n: parts.agents }),
      parts.hooks && t('ext.hooks'),
      parts.mcp && t('ext.mcp'),
    ];
    for (const label of others) if (label) contents.append(' · ', make('span', { text: label }));
    const middle = make('div', {}, foldedText(plugin.summary), contents);

    // Right: operations
    const usable = panel.cliPath(plugin.cli) !== '';
    const operation = (label: string, verb: PluginVerb, highlighted = false) => {
      const button = make('button', {
        class: highlighted ? 'hot' : '',
        text: label,
        click: () => void panel.run(verb, plugin, plugin.reach, plugin.project),
      });
      button.dataset.cli = plugin.cli;
      button.disabled = !usable || panel.busy;
      return button;
    };
    const acts = make('div', { class: 'row-acts' });
    // Codex has no enable / disable command (that is done with /plugins inside Codex).
    if (plugin.cli === 'claude') {
      acts.append(plugin.active ? operation(t('ext.disable'), 'disable') : operation(t('ext.enable'), 'enable'));
    }
    acts.append(operation(t('ext.update'), 'update', plugin.upgrade !== null), operation(t('ext.uninstall'), 'uninstall'));
    if (plugin.site) {
      const link = make('a', { text: t('ext.site') });
      link.href = plugin.site;
      link.target = '_blank';
      acts.append(link);
    }
    acts.append(make('button', { text: t('ext.folder'), click: () => backend.cast('shell.reveal', plugin.folder) }));

    return make('div', { class: 'row plugin' }, name, middle, acts);
  }
}
