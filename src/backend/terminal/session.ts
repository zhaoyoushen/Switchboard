import fs from 'node:fs';
import * as pty from 'node-pty';
import { keyed, renderNote, type Locale, type Note, type TextKey, type Vars } from '../../common/locale';
import type { AgentSpec, Phase, SessionView } from '../../common/model';
import { locate } from '../agents/which';
import { ActivityTracker } from '../detect/activity';
import { ClaudeTracker } from '../detect/claude';
import { CodexTracker } from '../detect/codex';
import type { SessionPort, Tracker } from '../detect/tracker';
import { folderFault } from '../extensions/places';
import type { SavedSession } from '../state';
import { childEnvironment, commandLine, tokenize } from './launch';
import { endProcessGroup } from './processGroup';

/** Output kept per session so a reloaded window can replay it (characters). */
const SCROLLBACK_CHARS = 1_000_000;
/** A resumed process that dies with an error this quickly is taken as "nothing to resume". */
const RESUME_GRACE_MS = 8000;

const DIM = '\x1b[90m';
const RED = '\x1b[31m';
const AMBER = '\x1b[33m';
const RESET = '\x1b[0m';

/** What a session needs from its surroundings. */
export interface SessionEnv {
  locale(): Locale;
  say(key: TextKey, vars?: Vars): string;
  specFor(agentId: string): AgentSpec;
  hookConfig(sessionId: string): string;
  remember(entry: SavedSession): void;
  holderOf(thread: string, exceptFor: string): string | null;
  onOutput(sessionId: string, data: string): void;
  /** `previous` is set only when the phase itself changed. */
  onChange(view: SessionView, previous: Phase | null): void;
}

/** What it takes to continue a conversation. */
type Conversation = Pick<SavedSession, 'resumeToken' | 'memo'>;

/** Ended from outside (Unix): by a signal, or with the exit code a program gives itself on receiving one. */
const signalled = (end: { exitCode: number; signal?: number }) =>
  process.platform !== 'win32' && (!!end.signal || [129, 130, 131, 137, 143].includes(end.exitCode));

class Scrollback {
  private pieces: string[] = [];
  private total = 0;

  constructor(private readonly limit: number) {}

  add(piece: string) {
    this.pieces.push(piece);
    this.total += piece.length;
    while (this.total > this.limit && this.pieces.length > 1) {
      this.total -= this.pieces.shift()!.length;
    }
  }

  dump() {
    if (this.pieces.length > 1) this.pieces = [this.pieces.join('')];
    return this.pieces[0] ?? '';
  }
}

function trackerFor(port: SessionPort): Tracker {
  switch (port.spec.detector) {
    case 'hooks':
      return new ClaudeTracker(port);
    case 'codex':
      return new CodexTracker(port);
    default:
      return new ActivityTracker(port);
  }
}

/** One agent process, its terminal size, its scrollback and the tracker that watches it. */
export class LiveSession implements SessionPort {
  readonly view: SessionView;
  spec: AgentSpec;
  memo: Record<string, string>;

  private tracker: Tracker;
  private child: pty.IPty | null = null;
  /** Settles once the process stopped last is gone; null when there is nothing to wait for. */
  private gone: Promise<void> | null = null;
  private closed = false;
  private rebooting: Promise<void> | null = null;
  private readonly scrollback = new Scrollback(SCROLLBACK_CHARS);
  private cols = 120;
  private rows = 30;

  constructor(
    saved: SavedSession,
    private readonly env: SessionEnv,
  ) {
    this.view = {
      id: saved.id,
      agent: saved.agent,
      title: saved.title,
      dir: saved.dir,
      phase: 'idle',
      since: Date.now(),
      note: null,
      resumeToken: saved.resumeToken ?? '',
      born: saved.born,
      extraArgs: saved.extraArgs ?? '',
    };
    this.memo = { ...(saved.memo ?? {}) };
    this.spec = env.specFor(saved.agent);
    this.tracker = trackerFor(this);
  }

  snapshot(): SessionView {
    return { ...this.view };
  }

  history(): string {
    return this.scrollback.dump();
  }

  // ── SessionPort ──

  report(phase: Phase, note?: Note | null, repeat = false) {
    const before = this.view.phase;
    const noteChanged = note !== undefined && JSON.stringify(note) !== JSON.stringify(this.view.note);
    if (phase === before && !noteChanged && !repeat) return;
    if (note !== undefined) this.view.note = note;
    if (phase !== before) {
      this.view.phase = phase;
      this.view.since = Date.now();
    }
    this.env.onChange(this.snapshot(), phase !== before ? before : null);
  }

  save() {
    const { id, agent, title, dir, resumeToken, born, extraArgs } = this.view;
    this.env.remember({ id, agent, title, dir, resumeToken, memo: this.memo, born, extraArgs });
  }

  holderOf(thread: string) {
    return this.env.holderOf(thread, this.view.id);
  }

  hookConfig() {
    return this.env.hookConfig(this.view.id);
  }

  // ── Driven by the hub ──

  /**
   * Start the agent, continuing the earlier conversation when the tracker says that is possible.
   * @param given the conversation just given up because resuming it failed. It is taken back if the fresh
   *              start fails as well: then the agent itself is at fault (a bad argument, a broken install).
   */
  start(resume = this.tracker.resumable(), given?: Conversation) {
    const { view, spec } = this;
    const takeBack = () => {
      if (!given) return;
      view.resumeToken = given.resumeToken;
      this.memo = given.memo;
      this.save();
    };
    const fault = folderFault(view.dir);
    if (fault) return this.refuse(fault === 'fault.noDir' ? 'fault.dirGone' : fault, { dir: view.dir });

    const program = locate(spec.exe);
    if (!program) {
      const hint = spec.setupHint ? this.env.say('fault.setup', { hint: renderNote(this.env.locale(), spec.setupHint) }) : '';
      return this.refuse('fault.notInstalled', { exe: spec.exe, name: spec.label }, hint);
    }

    let child: pty.IPty;
    try {
      const argv = [...tokenize(spec.baseArgs), ...this.tracker.launchArgs(resume), ...tokenize(view.extraArgs)];
      const target = commandLine(program, argv);
      child = pty.spawn(target.file, target.args, {
        name: 'xterm-256color',
        cols: this.cols,
        rows: this.rows,
        cwd: view.dir,
        env: childEnvironment(view.id),
        useConpty: true,
      });
    } catch (err: any) {
      takeBack();
      return this.refuse('fault.spawn', { name: spec.label, exe: program, why: err?.message ?? String(err) });
    }

    const launchedAt = Date.now();
    this.child = child;
    view.exitCode = undefined;
    this.report('idle', resume ? keyed('note.resumed') : null, true);
    this.tracker.started();

    // A restart or close replaces this.child; events from the old process are then ignored.
    child.onData((data) => {
      if (this.child !== child) return;
      this.print(data);
      this.tracker.output(data);
    });
    child.onExit((end) => {
      if (this.child !== child) return;
      this.child = null;
      // Death by signal is reported apart from the exit code (Unix only); number it as shells do.
      const exitCode = end.signal ? 128 + end.signal : end.exitCode;
      const failedAtOnce = exitCode !== 0 && !signalled(end) && Date.now() - launchedAt < RESUME_GRACE_MS;
      if (resume && failedAtOnce) {
        const conversation = { resumeToken: view.resumeToken, memo: { ...this.memo } };
        this.print(`\r\n${AMBER}${this.env.say('session.resumeFailed')}${RESET}\r\n`);
        this.tracker.resumeRejected();
        this.start(false, conversation);
        return;
      }
      if (failedAtOnce) takeBack();
      view.exitCode = exitCode;
      this.report('ended', keyed('note.exited', { code: exitCode }), true);
    });
  }

  /** Starting went wrong in a way `start` does not expect. */
  failed(err: unknown) {
    this.refuse('fault.spawn', { name: this.spec.label, exe: this.spec.exe, why: err instanceof Error ? err.message : String(err) });
  }

  type(data: string) {
    if (!this.child) return;
    this.tracker.typed(data);
    this.child.write(data);
  }

  fit(cols: number, rows: number) {
    if (cols < 2 || rows < 2 || (cols === this.cols && rows === this.rows)) return;
    this.cols = cols;
    this.rows = rows;
    this.tracker.resized();
    try {
      this.child?.resize(cols, rows);
    } catch {
      // the process is already gone
    }
  }

  /** Kill and start again, picking up changes made to the agent definition in the meantime. */
  reboot(): Promise<void> {
    return (this.rebooting ??= this.restart().finally(() => (this.rebooting = null)));
  }

  private async restart() {
    this.print(`\r\n${DIM}${this.env.say('session.rebootBanner')}${RESET}\r\n`);
    // Two processes must not continue the same conversation: start once the old one is gone.
    const gone = this.halt();
    if (gone) await gone;
    if (this.closed) return;
    this.spec = this.env.specFor(this.view.agent);
    this.tracker = trackerFor(this);
    this.start();
  }

  /** The user says this session needs no attention. */
  rest() {
    if (this.view.phase !== 'ended') this.report('idle', null);
  }

  hookEvent(event: any) {
    if (!this.child) return; // a late word from a process that has ended must not revive the session
    this.tracker.hookEvent(event);
  }

  /** Stop for good: a restart under way does not start the agent again. */
  async close(): Promise<void> {
    this.closed = true;
    await this.halt();
  }

  /**
   * Stop the process. Windows ends it at once, and there is nothing to wait for: node-pty reports the exit
   * only a second later. Elsewhere the promise settles when the process and its group are gone.
   */
  private halt(): Promise<void> | null {
    const child = this.child;
    this.child = null;
    this.tracker.stop();
    if (!child) return this.gone;

    if (process.platform !== 'win32') return (this.gone = endProcessGroup(child.pid));
    try {
      child.kill();
    } catch {
      // already dead
    }
    return this.gone;
  }

  private print(data: string) {
    this.scrollback.add(data);
    this.env.onOutput(this.view.id, data);
  }

  /** Could not start: explain in the terminal (current language) and on the card (language-neutral). */
  private refuse(key: TextKey, vars: Vars, extraLine = '') {
    const tail = extraLine ? `\r\n${extraLine}` : '';
    this.print(`${RED}${this.env.say(key, vars)}${tail}${RESET}\r\n`);
    this.view.exitCode = -1;
    this.report('ended', keyed(key, vars), true);
  }
}
