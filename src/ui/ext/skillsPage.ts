import { pluginKey, type SkillEntry, type SkillOrigin } from '../../common/model';
import { backend, confirmed, savePrefs, state, t } from '../app';
import { byId, make } from '../dom';
import type { ExtPanel } from './panel';
import { CLI_LABEL, foldedText, matches, type Page } from './shared';

/** Where each group of skills lives, shown beside the group's title. */
const WHERE: Record<Exclude<SkillOrigin, 'project'>, string> = {
  personal: '~/.claude/skills',
  plugin: '~/.claude/plugins/cache · ~/.codex/plugins/cache',
  cloud: '~/.claude/skills/synced',
  codex: '~/.agents/skills · ~/.codex/skills · ./.agents/skills',
};

const keyOf = (skill: SkillEntry) => (skill.plugin ? pluginKey(skill.plugin.cli, skill.plugin.id) : '');

/** Every skill on the machine, grouped by where it comes from. */
export class SkillsPage implements Page {
  private readonly rows = byId('skill-rows');
  private readonly origin = byId<HTMLSelectElement>('skill-origin');
  private readonly chip = byId('skill-chip');
  private readonly viewer = byId<HTMLDialogElement>('doc-dlg');
  /** When set, only the skills of this plugin (a plugin key) are listed. */
  private plugin = '';
  private viewing = '';

  constructor(private readonly panel: ExtPanel) {
    this.origin.addEventListener('change', () => {
      if (this.origin.value !== 'plugin') this.plugin = '';
      this.draw();
    });
    byId('skill-chip-clear').addEventListener('click', () => {
      this.forgetPlugin();
      this.draw();
    });
    byId('skill-add-project').addEventListener('click', () => void this.addProject());
    byId('doc-close').addEventListener('click', () => this.viewer.close());
    byId('doc-folder').addEventListener('click', () => {
      if (this.viewing) backend.cast('shell.reveal', this.viewing);
    });
  }

  onlyPlugin(key: string) {
    this.plugin = key;
    this.origin.value = 'plugin';
  }

  forgetPlugin() {
    if (!this.plugin) return;
    this.plugin = '';
    this.origin.value = 'any';
  }

  draw() {
    const inventory = this.panel.inventory;
    this.rows.replaceChildren();
    if (!inventory) return;

    // The plugin being filtered on may have been uninstalled meanwhile.
    const filtered = this.plugin ? this.panel.plugin(this.plugin) : undefined;
    if (this.plugin && !filtered) this.forgetPlugin();
    this.chip.hidden = !filtered;
    if (filtered) {
      byId('skill-chip-text').textContent = t('ext.pluginChip', { name: `${filtered.name} · ${CLI_LABEL[filtered.cli]}` });
      this.origin.value = 'plugin';
    }

    const query = this.panel.query();
    const chosen = this.origin.value as SkillOrigin | 'any';
    const from = (origin: SkillOrigin) => inventory.skills.filter((skill) => skill.origin === origin);
    const group = (origin: SkillOrigin, where: string, skills: SkillEntry[]) => {
      if (chosen !== 'any' && chosen !== origin) return;
      const hits = skills.filter((skill) => matches(query, skill.name, skill.summary, skill.plugin?.id));
      if (!hits.length) return;
      this.rows.append(
        make(
          'div',
          { class: 'group-head' },
          make('span', { class: 'group-title', text: t(`ext.group.${origin}`) }),
          make('span', { class: 'group-path', text: where, tip: where }),
          make('span', { class: 'group-count', text: String(hits.length) }),
        ),
        ...hits.map((skill) => this.row(skill)),
      );
    };

    for (const project of inventory.projects) {
      group('project', project, from('project').filter((skill) => skill.project === project));
    }
    group('personal', WHERE.personal, from('personal'));
    group('plugin', WHERE.plugin, from('plugin').filter((skill) => !this.plugin || keyOf(skill) === this.plugin));
    group('cloud', WHERE.cloud, from('cloud'));
    group('codex', WHERE.codex, from('codex'));

    if (!this.rows.childElementCount) this.rows.append(make('div', { class: 'ext-empty', text: t('ext.nothing') }));
  }

  private row(skill: SkillEntry): HTMLElement {
    const name = make('div', { class: 'row-name', text: skill.name });
    const chip = (cls: string, text: string) => name.append(make('span', { class: `chip ${cls}`.trim(), text }));

    if (skill.muted) chip('warn', t('ext.tagMuted'));
    if (skill.implicit === false) chip('', t('ext.tagManual'));
    else if (skill.slash) chip('', t('ext.tagSlash'));
    if (skill.mirrored) chip('good', t('ext.mirrored'));
    if (skill.plugin) {
      const key = keyOf(skill);
      const owner = this.panel.plugin(key)?.name ?? skill.plugin.id;
      name.append(
        make('span', {
          class: 'chip jump',
          text: `🧩 ${owner}${skill.plugin.cli === 'codex' ? ' · Codex' : ''}`,
          tip: t('ext.fromPluginTip'),
          click: () => this.panel.showPlugin(key),
        }),
      );
    }

    const acts = make(
      'div',
      { class: 'row-acts' },
      make('button', { text: t('ext.read'), click: () => void this.view(skill) }),
      make('button', { text: t('ext.folder'), click: () => backend.cast('shell.reveal', skill.doc) }),
    );
    // Skills that already belong to Codex need no copy.
    if (skill.origin !== 'codex' && skill.plugin?.cli !== 'codex') {
      acts.append(
        make('button', {
          text: t(skill.mirrored ? 'ext.remirror' : 'ext.mirror'),
          tip: t(skill.mirrored ? 'ext.remirrorTip' : 'ext.mirrorTip'),
          click: () => void this.mirror(skill),
        }),
      );
    }
    return make('div', { class: skill.muted ? 'row dim' : 'row' }, name, foldedText(skill.summary), acts);
  }

  private async view(skill: SkillEntry) {
    const body = byId('doc-text');
    this.viewing = skill.doc;
    byId('doc-name').textContent = skill.name;
    byId('doc-path').textContent = skill.doc;
    body.textContent = '…';
    this.viewer.showModal();
    body.textContent = await backend.call('ext.doc', skill.doc);
  }

  private async mirror(skill: SkillEntry) {
    const panel = this.panel;
    if (panel.busy) return;
    if (skill.mirrored && !(await confirmed(t('ext.confirmRemirror', { name: skill.name })))) return;
    panel.setBusy(true);
    const outcome = await backend.call('ext.mirror', skill.doc);
    panel.setBusy(false);
    if (outcome.ok) panel.status(t('ext.mirrorDone', { path: outcome.text }), 'good');
    else panel.status(t('ext.mirrorFailed', { why: outcome.text }), 'bad');
    await panel.rescan();
  }

  /** Add a folder whose .claude/skills should be listed even without a session in it. */
  private async addProject() {
    const folder = await backend.call('dialog.folder', state.prefs.recentDir);
    if (!folder) return;
    const known = state.prefs.extraProjects;
    if (!known.includes(folder)) await savePrefs({ extraProjects: [...known, folder] });
    await this.panel.rescan();
  }
}
