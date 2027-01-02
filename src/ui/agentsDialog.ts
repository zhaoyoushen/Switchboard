import { CUSTOM_AGENT_TEMPLATE, MAX_SETTLE_MS, MIN_SETTLE_MS, type AgentSpec } from '../common/model';
import { agentOf, backend, confirmed, noteText, refreshAgents, state, t } from './app';
import { byId, make, showTop } from './dom';

/** Hooks report the state exactly; only the other detectors use the pattern and the timeout. */
const guesses = (spec: AgentSpec) => spec.detector !== 'hooks';

/** List on the left, editor on the right, for the agents sessions can be started with. */
export class AgentsDialog {
  private readonly dialog = byId<HTMLDialogElement>('agents-dlg');
  private readonly list = byId('agent-list');
  private readonly stateLine = byId('agent-state');
  private readonly problem = byId('agent-problem');
  private readonly inputs = {
    label: byId<HTMLInputElement>('agent-label'),
    tag: byId<HTMLInputElement>('agent-tag'),
    exe: byId<HTMLInputElement>('agent-exe'),
    args: byId<HTMLInputElement>('agent-args'),
    detector: byId<HTMLSelectElement>('agent-detector'),
    pattern: byId<HTMLInputElement>('agent-pattern'),
    settle: byId<HTMLInputElement>('agent-settle'),
  };
  /** The agent in the editor: a copy of a saved one, or a draft with an empty id. */
  private draft: AgentSpec | null = null;

  /** @param changed called whenever the set of agents was modified */
  constructor(private readonly changed: () => void) {
    byId('agent-add').addEventListener('click', () =>
      this.edit({ ...CUSTOM_AGENT_TEMPLATE, id: '', label: t('agents.draftName'), exe: '' }),
    );
    byId('agent-close').addEventListener('click', () => this.dialog.close());
    byId('agent-remove').addEventListener('click', () => void this.remove());
    byId('agent-restore').addEventListener('click', () => void this.restore());
    byId('agent-form').addEventListener('submit', (event) => {
      event.preventDefault();
      void this.save();
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  async open(selectId?: string) {
    await refreshAgents();
    const opening = !this.dialog.open;
    if (opening) this.dialog.showModal();
    this.edit(agentOf(selectId ?? this.draft?.id ?? '') ?? state.agents[0]);
    if (opening) showTop(this.dialog);
  }

  /** The language changed while the dialog is showing. */
  refresh() {
    if (this.dialog.open && this.draft) this.edit(this.draft);
  }

  private edit(spec: AgentSpec | undefined) {
    this.draft = spec ? { ...spec } : null;
    this.drawList();
    const draft = this.draft;
    if (!draft) return;

    const { inputs } = this;
    inputs.label.value = draft.label;
    inputs.tag.value = draft.tag;
    inputs.exe.value = draft.exe;
    inputs.args.value = draft.baseArgs;
    inputs.detector.value = draft.detector;
    inputs.pattern.value = draft.promptPattern;
    inputs.settle.value = String(draft.settleMs);
    inputs.label.disabled = inputs.tag.disabled = draft.stock;

    const saved = agentOf(draft.id);
    byId('agent-guessing').hidden = !guesses(draft);
    byId('agent-remove').hidden = draft.stock || !saved;
    byId('agent-restore').hidden = !draft.stock;
    this.problem.textContent = '';

    if (!saved) {
      this.stateLine.dataset.state = 'draft';
      this.stateLine.textContent = t('agents.stateDraft');
    } else if (saved.location) {
      this.stateLine.dataset.state = 'found';
      this.stateLine.textContent = t('agents.stateFound', { path: saved.location });
    } else {
      this.stateLine.dataset.state = 'missing';
      const how = saved.setupHint ? ` — ${t('launch.setup', { hint: noteText(saved.setupHint) })}` : '';
      this.stateLine.textContent = t('agents.stateMissing', { exe: saved.exe }) + how;
    }
  }

  private drawList() {
    const rows = state.agents.map((agent) => {
      const tag = make('span', { class: 'agent-tag', text: agent.tag });
      tag.style.background = agent.tint;
      return make(
        'li',
        { class: agent.id === this.draft?.id ? 'picked' : '', click: () => this.edit(agent) },
        tag,
        make('span', { class: 'agent-name', text: agent.label }),
        !agent.location && make('span', { class: 'agent-absent', text: t('agents.absent') }),
      );
    });
    this.list.replaceChildren(...rows);
  }

  private async save() {
    const draft = this.draft;
    if (!draft) return;
    const { inputs } = this;
    const exe = inputs.exe.value.trim();
    if (!exe) return this.refuse(inputs.exe, t('agents.needExe'));

    // Fields that do not apply are out of sight: leave their values as they are, and do not check them.
    let { promptPattern, settleMs } = draft;
    if (guesses(draft)) {
      promptPattern = inputs.pattern.value;
      try {
        new RegExp(promptPattern, 'i');
      } catch (err: any) {
        return this.refuse(inputs.pattern, t('agents.badPattern', { why: err.message }));
      }
      settleMs = Number(inputs.settle.value); // 0 when empty or not a number
      if (!(settleMs >= MIN_SETTLE_MS && settleMs <= MAX_SETTLE_MS)) {
        return this.refuse(inputs.settle, t('agents.badSettle', { min: MIN_SETTLE_MS, max: MAX_SETTLE_MS }));
      }
    }

    const spec: AgentSpec = {
      ...draft,
      label: inputs.label.value.trim() || exe,
      tag: inputs.tag.value.trim(),
      exe,
      baseArgs: inputs.args.value.trim(),
      promptPattern,
      settleMs,
    };
    const idsBefore = new Set(state.agents.map((agent) => agent.id));
    state.agents = await backend.call('agent.save', spec);
    // a new agent receives its id from the main process: it is the one that was not there before
    this.edit(spec.id ? agentOf(spec.id) : state.agents.find((agent) => !idsBefore.has(agent.id)));
    this.changed();
  }

  /** Nothing is saved: say what is wrong with `input` and put the cursor there. */
  private refuse(input: HTMLInputElement, why: string) {
    this.problem.textContent = why;
    input.focus();
  }

  private async remove() {
    const draft = this.draft;
    if (!draft || draft.stock || !(await confirmed(t('agents.confirmRemove', { name: draft.label })))) return;
    state.agents = await backend.call('agent.remove', draft.id);
    this.edit(state.agents[0]);
    this.changed();
  }

  private async restore() {
    const draft = this.draft;
    if (!draft?.stock) return;
    state.agents = await backend.call('agent.restore', draft.id);
    this.edit(agentOf(draft.id));
    this.changed();
  }
}
