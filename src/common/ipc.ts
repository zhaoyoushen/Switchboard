import type {
  AgentSpec,
  AgentView,
  CatalogPage,
  Cli,
  Inventory,
  LaunchRequest,
  LaunchResult,
  OpOutcome,
  PluginTarget,
  PluginVerb,
  Prefs,
  SessionView,
} from './model';

/** Something the user has to know, shown until they have confirmed it. */
export interface Notice {
  id: number;
  message: string;
  detail: string;
}

/** Requests from the window that get an answer. */
export interface Calls {
  'session.all'(): SessionView[];
  'session.launch'(request: LaunchRequest): LaunchResult;
  'session.close'(id: string): void;
  'session.reboot'(id: string): void;
  'session.scrollback'(id: string): string;
  'agent.all'(): AgentView[];
  'agent.save'(spec: AgentSpec): AgentView[];
  'agent.remove'(id: string): AgentView[];
  'agent.restore'(id: string): AgentView[];
  'prefs.get'(): Prefs;
  'prefs.patch'(patch: Partial<Prefs>): Prefs;
  'dialog.folder'(startAt?: string): string | null;
  'dialog.confirm'(question: string): boolean;
  'notice.all'(): Notice[];
  'ext.inventory'(): Inventory;
  'ext.catalog'(cli: Cli, fresh: boolean): CatalogPage;
  'ext.syncMarkets'(cli: Cli): OpOutcome;
  'ext.addMarket'(source: string): OpOutcome;
  'ext.plugin'(verb: PluginVerb, id: string, target: PluginTarget): OpOutcome;
  'ext.doc'(file: string): string;
  'ext.mirror'(file: string): OpOutcome;
}

/** Fire-and-forget messages from the window. */
export interface Casts {
  'session.input'(id: string, data: string): void;
  'session.fit'(id: string, cols: number, rows: number): void;
  'session.rest'(id: string): void;
  'shell.reveal'(target: string): void;
  'notice.dismiss'(id: number): void;
}

/** Messages pushed to the window. */
export interface Feeds {
  'session.output'(id: string, data: string): void;
  'session.changed'(view: SessionView): void;
  'session.gone'(id: string): void;
  'session.spotlight'(id: string): void;
  'notice.changed'(notices: Notice[]): void;
}

// The name tables double as the allow-lists enforced by the preload script. Declaring them as
// records makes the compiler complain when a channel is added above but forgotten here.
const callNames: Record<keyof Calls, true> = {
  'session.all': true,
  'session.launch': true,
  'session.close': true,
  'session.reboot': true,
  'session.scrollback': true,
  'agent.all': true,
  'agent.save': true,
  'agent.remove': true,
  'agent.restore': true,
  'prefs.get': true,
  'prefs.patch': true,
  'dialog.folder': true,
  'dialog.confirm': true,
  'notice.all': true,
  'ext.inventory': true,
  'ext.catalog': true,
  'ext.syncMarkets': true,
  'ext.addMarket': true,
  'ext.plugin': true,
  'ext.doc': true,
  'ext.mirror': true,
};
const castNames: Record<keyof Casts, true> = {
  'session.input': true,
  'session.fit': true,
  'session.rest': true,
  'shell.reveal': true,
  'notice.dismiss': true,
};
const feedNames: Record<keyof Feeds, true> = {
  'session.output': true,
  'session.changed': true,
  'session.gone': true,
  'session.spotlight': true,
  'notice.changed': true,
};

export const CALLS = new Set<string>(Object.keys(callNames));
export const CASTS = new Set<string>(Object.keys(castNames));
export const FEEDS = new Set<string>(Object.keys(feedNames));

type Answer<F> = F extends (...args: any[]) => infer R ? Promise<Awaited<R>> : never;

/** What the preload script exposes to the page as `window.switchboard`. */
export interface Bridge {
  call<K extends keyof Calls>(name: K, ...args: Parameters<Calls[K]>): Answer<Calls[K]>;
  cast<K extends keyof Casts>(name: K, ...args: Parameters<Casts[K]>): void;
  feed<K extends keyof Feeds>(name: K, listener: Feeds[K]): void;
}

export const BRIDGE_GLOBAL = 'switchboard';
