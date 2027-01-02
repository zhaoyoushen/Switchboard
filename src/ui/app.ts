import { BRIDGE_GLOBAL, type Bridge } from '../common/ipc';
import { pickLocale, renderNote, translate, type Locale, type Note, type TextKey, type Vars } from '../common/locale';
import type { AgentView, Prefs } from '../common/model';

/** The channel to the main process, installed by the preload script. */
export const backend = (window as unknown as Record<string, Bridge>)[BRIDGE_GLOBAL];

// ── State shared by the whole window ──

interface AppState {
  prefs: Prefs;
  agents: AgentView[];
}

export const state = {} as AppState;

export async function loadState() {
  [state.prefs, state.agents] = await Promise.all([backend.call('prefs.get'), backend.call('agent.all')]);
}

export async function savePrefs(patch: Partial<Prefs>) {
  Object.assign(state.prefs, patch); // show the change at once; the answer below is authoritative
  state.prefs = await backend.call('prefs.patch', patch);
}

export async function refreshAgents(): Promise<AgentView[]> {
  state.agents = await backend.call('agent.all');
  return state.agents;
}

/** confirm(), in the language of the app. The sessions go on while the question is open. */
export const confirmed = (question: string) => backend.call('dialog.confirm', question);

export const agentOf = (id: string) => state.agents.find((agent) => agent.id === id);

// ── Wording ──

export const locale = (): Locale => pickLocale(state.prefs?.locale);
export const t = (key: TextKey, vars?: Vars) => translate(locale(), key, vars);
export const noteText = (note: Note | null | undefined) => renderNote(locale(), note);

/**
 * Fill in the wording of everything under `root` that names a text key (see index.html).
 * Called once at start-up and again whenever the language changes.
 */
export function localize(root: ParentNode = document) {
  const each = (attribute: string, apply: (node: HTMLElement, text: string) => void) => {
    for (const node of root.querySelectorAll<HTMLElement>(`[${attribute}]`)) {
      apply(node, t(node.getAttribute(attribute) as TextKey));
    }
  };
  each('data-t', (node, text) => (node.textContent = text));
  each('data-t-rich', (node, text) => (node.innerHTML = text)); // our own dictionary, never user input
  each('data-t-tip', (node, text) => (node.title = text));
  each('data-t-label', (node, text) => (node.ariaLabel = text));
  each('data-t-hint', (node, text) => ((node as HTMLInputElement).placeholder = text));
  document.documentElement.lang = locale() === 'zh' ? 'zh-CN' : 'en';
}

/** Tag an element with text keys so `localize` keeps it current. */
export function keyedText<T extends HTMLElement>(node: T, keys: { text?: TextKey; tip?: TextKey }): T {
  if (keys.text) node.setAttribute('data-t', keys.text);
  if (keys.tip) node.setAttribute('data-t-tip', keys.tip);
  return node;
}
