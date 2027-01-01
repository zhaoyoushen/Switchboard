import crypto from 'node:crypto';
import type { Locale, TextKey, Vars } from '../../common/locale';
import type { AgentSpec, Phase, SessionView } from '../../common/model';
import type { HookReceiver } from '../hooks/receiver';
import type { SavedSession, Vault } from '../state';
import { LiveSession, type SessionEnv } from './session';

export interface HubListener {
  output(sessionId: string, data: string): void;
  changed(view: SessionView): void;
  /** The phase moved from `previous` to `view.phase`. */
  phaseMoved(view: SessionView, previous: Phase): void;
  gone(sessionId: string): void;
}

export interface HubServices {
  vault: Vault;
  hooks: HookReceiver;
  locale(): Locale;
  say(key: TextKey, vars?: Vars): string;
  specFor(agentId: string): AgentSpec;
}

/** Owns every live session and relays what happens to them. */
export class SessionHub {
  private readonly live = new Map<string, LiveSession>();
  /** Processes of closed sessions that are still winding down. */
  private readonly leaving = new Set<Promise<void>>();
  private readonly env: SessionEnv;
  private closing = false;

  constructor(
    private readonly services: HubServices,
    private readonly listener: HubListener,
  ) {
    this.env = {
      locale: services.locale,
      say: services.say,
      specFor: services.specFor,
      hookConfig: (id) => services.hooks.configFor(id),
      remember: (entry) => services.vault.putSession(entry),
      holderOf: (thread, exceptFor) => {
        const others = Array.from(this.live.values()).filter(({ view }) => view.id !== exceptFor && view.phase !== 'ended');
        return others.find(({ memo }) => memo.thread === thread)?.view.title ?? null;
      },
      onOutput: (id, data) => listener.output(id, data),
      onChange: (view, previous) => {
        listener.changed(view);
        if (previous !== null) listener.phaseMoved(view, previous);
      },
    };
  }

  get size() {
    return this.live.size;
  }

  views(): SessionView[] {
    return Array.from(this.live.values(), (session) => session.snapshot());
  }

  history(id: string): string {
    return this.live.get(id)?.history() ?? '';
  }

  /** Bring back the sessions of the previous run, resuming their conversations where possible. */
  reopenSaved() {
    for (const saved of this.services.vault.sessions) {
      const session = this.admit(saved);
      try {
        session.start();
      } catch (err) {
        // one session that cannot start must not keep the others, or the app, from starting
        console.error(`[hub] could not start ${saved.id}`, err);
        session.failed(err);
      }
    }
  }

  open(agent: string, title: string, dir: string, extraArgs: string): SessionView {
    // The app may quit while a worktree is being made: nobody would wait for, or remember, this agent.
    if (this.closing) throw new Error('Switchboard is quitting');
    const saved: SavedSession = {
      id: crypto.randomUUID(),
      agent,
      title,
      dir,
      resumeToken: '',
      memo: {},
      born: Date.now(),
      extraArgs,
    };
    const session = this.admit(saved);
    session.save();
    session.start(false);
    return session.snapshot();
  }

  close(id: string) {
    const session = this.live.get(id);
    if (!session) return;
    const gone = session.close();
    this.leaving.add(gone);
    void gone.then(() => this.leaving.delete(gone));
    this.live.delete(id);
    this.services.vault.dropSession(id);
    this.services.hooks.discard(id);
    this.listener.gone(id);
  }

  async reboot(id: string) {
    await this.live.get(id)?.reboot();
  }

  type(id: string, data: string) {
    this.live.get(id)?.type(data);
  }

  fit(id: string, cols: number, rows: number) {
    this.live.get(id)?.fit(cols, rows);
  }

  rest(id: string) {
    this.live.get(id)?.rest();
  }

  hookEvent(id: string, event: unknown) {
    this.live.get(id)?.hookEvent(event);
  }

  /** Stop every agent. Settles when all of them, including those closed a moment ago, are gone. */
  async closeAll() {
    this.closing = true;
    await Promise.all([...this.leaving, ...Array.from(this.live.values(), (session) => session.close())]);
  }

  private admit(saved: SavedSession): LiveSession {
    const session = new LiveSession(saved, this.env);
    this.live.set(saved.id, session);
    this.listener.changed(session.snapshot());
    return session;
  }
}
