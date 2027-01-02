import { keyed } from '../../common/locale';
import { CUSTOM_AGENT_TEMPLATE, MIN_SETTLE_MS, type AgentSpec, type AgentView, type Prefs } from '../../common/model';
import { locate } from './which';

const STOCK: readonly AgentSpec[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    tag: 'CC',
    tint: '#d97757',
    exe: 'claude',
    baseArgs: '',
    detector: 'hooks',
    promptPattern: '',
    settleMs: 0,
    stock: true,
    setupHint: keyed('setup.claude'),
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    tag: 'CX',
    tint: '#10a37f',
    exe: 'codex',
    // Ask Codex to announce "turn complete" / "approval requested" as OSC 9 notifications,
    // which the codex tracker reads from the output stream.
    baseArgs: '-c tui.notifications=true -c tui.notification_method=osc9',
    detector: 'codex',
    promptPattern: String.raw`approval requested|wants to (edit|run)|would you like to|allow command|approve|\[y/n\]|\(y/n\)`,
    settleMs: 4000,
    stock: true,
    setupHint: keyed('setup.codex'),
  },
];

export const isStock = (id: string) => STOCK.some((spec) => spec.id === id);

/** Stock agents with the user's tweaks applied, followed by the user's own agents. */
export function agentSpecs(prefs: Prefs): AgentSpec[] {
  const stock = STOCK.map((spec) => ({ ...spec, ...prefs.stockTweaks[spec.id] }));
  const own = prefs.userAgents.map((spec) => ({ ...CUSTOM_AGENT_TEMPLATE, ...spec, stock: false }));
  return [...stock, ...own];
}

export function agentSpec(prefs: Prefs, id: string): AgentSpec | undefined {
  return agentSpecs(prefs).find((spec) => spec.id === id);
}

export function agentViews(prefs: Prefs): AgentView[] {
  return agentSpecs(prefs).map((spec) => ({ ...spec, location: locate(spec.exe) }));
}

/** Stand-in for a session whose agent definition has since been deleted. */
export function orphanSpec(id: string, label: string): AgentSpec {
  return { ...CUSTOM_AGENT_TEMPLATE, id, label, tag: '?', exe: id, promptPattern: '' };
}

/** The preference change that stores `incoming` (a tweak for a stock agent, a full entry otherwise). */
export function storeAgent(prefs: Prefs, incoming: AgentSpec): Partial<Prefs> {
  if (isStock(incoming.id)) {
    const { exe, baseArgs, promptPattern, settleMs } = incoming;
    return { stockTweaks: { ...prefs.stockTweaks, [incoming.id]: { exe, baseArgs, promptPattern, settleMs } } };
  }
  const entry: AgentSpec = {
    ...CUSTOM_AGENT_TEMPLATE,
    ...incoming,
    id: incoming.id || `custom-${Date.now().toString(36)}`,
    tag: (incoming.tag || incoming.label || '?').slice(0, 3),
    settleMs: Math.max(MIN_SETTLE_MS, Number(incoming.settleMs) || CUSTOM_AGENT_TEMPLATE.settleMs),
    stock: false,
  };
  const userAgents = [...prefs.userAgents];
  const slot = userAgents.findIndex((spec) => spec.id === entry.id);
  if (slot < 0) userAgents.push(entry);
  else userAgents[slot] = entry;
  return { userAgents };
}

/**
 * Two sets of changes to the stock agents in one. Where both changed a field the later change counts. Each set holds
 * all fields of an agent, as it was saved: those with their usual value have not been changed.
 */
export function mergeTweaks(earlier: Prefs['stockTweaks'], later: Prefs['stockTweaks']): Prefs['stockTweaks'] {
  const merged = { ...earlier, ...later };
  for (const id of Object.keys(merged)) {
    const usual = STOCK.find((spec) => spec.id === id);
    const changed = Object.entries(later[id] ?? {}).filter(([name, value]) => value !== usual?.[name as keyof AgentSpec]);
    merged[id] = { ...later[id], ...earlier[id], ...Object.fromEntries(changed) };
  }
  return merged;
}

export function removeAgent(prefs: Prefs, id: string): Partial<Prefs> {
  return { userAgents: prefs.userAgents.filter((spec) => spec.id !== id) };
}

export function restoreStockAgent(prefs: Prefs, id: string): Partial<Prefs> {
  const { [id]: _dropped, ...stockTweaks } = prefs.stockTweaks;
  return { stockTweaks };
}
