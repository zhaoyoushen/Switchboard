import type { AgentView, SessionView } from '../common/model';
import { agentOf, backend, noteText, refreshAgents, state, t } from './app';
import { byId, fillSelect, option, showTop } from './dom';
import { onWindows } from './platform';

interface Wiring {
  /** A session was started from the dialog. */
  launched(session: SessionView): void;
  manageAgents(selectedId: string): void;
}

/** The "new session" form. */
export class LaunchDialog {
  private readonly dialog = byId<HTMLDialogElement>('launch-dlg');
  private readonly agent = byId<HTMLSelectElement>('launch-agent');
  private readonly agentInfo = byId('launch-agent-info');
  private readonly title = byId<HTMLInputElement>('launch-title');
  private readonly dir = byId<HTMLInputElement>('launch-dir');
  private readonly worktree = byId<HTMLInputElement>('launch-worktree');
  private readonly extra = byId<HTMLInputElement>('launch-extra');
  private readonly problem = byId('launch-problem');
  private readonly go = byId<HTMLButtonElement>('launch-go');
  /** Counts the openings: a worktree can take longer to make than the user keeps the dialog open. */
  private opening = 0;

  constructor(private readonly wiring: Wiring) {
    if (!onWindows()) this.dir.placeholder = '/path/to/repo';
    this.agent.addEventListener('change', () => this.describeAgent());
    byId('launch-manage').addEventListener('click', () => wiring.manageAgents(this.agent.value));
    byId('launch-cancel').addEventListener('click', () => this.dialog.close());
    byId('launch-browse').addEventListener('click', async () => {
      const picked = await backend.call('dialog.folder', this.dir.value);
      if (picked) this.dir.value = picked;
    });
    byId('launch-form').addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submit();
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  async open() {
    await refreshAgents();
    this.listAgents(state.prefs.recentAgent);
    this.title.value = '';
    this.dir.value = state.prefs.recentDir;
    this.worktree.checked = false;
    this.extra.value = '';
    this.problem.textContent = '';
    this.go.disabled = false;
    this.opening++;
    showTop(this.dialog, this.title);
  }

  /** The agent list or the language changed while the dialog is showing. */
  refresh() {
    if (this.dialog.open) this.listAgents();
  }

  private listAgents(prefer?: string) {
    const label = (agent: AgentView) => `${agent.tag}  ${agent.label}${agent.location ? '' : t('launch.absentSuffix')}`;
    fillSelect(this.agent, state.agents.map((agent) => option(agent.id, label(agent))), prefer);
    if (!agentOf(this.agent.value)) this.agent.value = state.agents.find((agent) => agent.location)?.id ?? 'claude';
    this.describeAgent();
  }

  /** Under the agent list: where the program is and how its status is detected, or how to install it. */
  private describeAgent() {
    const agent = agentOf(this.agent.value);
    let line = '';
    if (agent?.location) {
      line = `${agent.location}  ·  ${t(`detectorHint.${agent.detector}`)}`;
    } else if (agent) {
      line = t('launch.missing', { exe: agent.exe });
      if (agent.setupHint) line += t('launch.setup', { hint: noteText(agent.setupHint) });
    }
    this.agentInfo.textContent = line;
    this.agentInfo.style.color = agent && !agent.location ? 'var(--ask)' : '';
  }

  private async submit() {
    this.problem.textContent = '';
    this.go.disabled = true;
    const { opening } = this;
    const request = {
      agent: this.agent.value,
      title: this.title.value,
      dir: this.dir.value,
      worktree: this.worktree.checked,
      extraArgs: this.extra.value,
    };
    try {
      const result = await backend.call('session.launch', request);
      const current = opening === this.opening; // else the dialog is being filled in for another session
      if (!result.ok) {
        if (current) this.problem.textContent = result.reason;
        return;
      }
      state.prefs.recentDir = request.dir.trim();
      state.prefs.recentAgent = request.agent;
      if (current) this.dialog.close();
      this.wiring.launched(result.session);
    } finally {
      if (opening === this.opening) this.go.disabled = false;
    }
  }
}
