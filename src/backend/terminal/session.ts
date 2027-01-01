import fs from 'node:fs';
import * as pty from 'node-pty';
import { keyed, renderNote, type Locale, type Note, type TextKey, type Vars } from '../../common/locale';
import type { AgentSpec, Phase, SessionView } from '../../common/model';
import { locate } from '../agents/which';
import { ActivityTracker } from '../detect/activity';
import { ClaudeTracker } from '../detect/claude';
import type { SessionPort, Tracker } from '../detect/tracker';
import type { SavedSession } from '../state';
import { childEnvironment, commandLine, tokenize } from './launch';

/** Output kept per session so a reloaded window can replay it (characters). */
const SCROLLBACK_CHARS = 1_000_000;
/** How long a closed process may take to wind down before it is killed outright (not needed on Windows). */
const HANGUP_GRACE_MS = 3000;
/** Nobody waits longer than this for a process to go away. */
const EXIT_WAIT_MS = 5000;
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
  onOutput(sessionId: string, data: string): void;
  /** `previous` is set only when the phase itself changed. */
  onChange(view: SessionView, previous: Phase | null): void;
}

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
      return new ActivityTracker(port, true);
    default:
      return new ActivityTracker(port, false);
  }
}

/** One agent process, its terminal size, its scrollback and the tracker that watches it. */
export class LiveSession implements SessionPort {
  readonly view: SessionView;
  spec: AgentSpec;
  memo: Record<string, string>;

  private tracker: Tracker;
  private child: pty.IPty | null = null;
  /** Settles once the process stopped last is gone. */
  private gone: Promise<void> = Promise.resolve();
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

  hookConfig() {
    return this.env.hookConfig(this.view.id);
  }

  // ── Driven by the hub ──

  /** Start the agent, continuing the earlier conversation when the tracker says that is possible. */
  start(resume = this.tracker.resumable()) {
    const { view, spec } = this;
    if (!fs.existsSync(view.dir)) return this.refuse('fault.dirGone', { dir: view.dir });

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
      return this.refuse('fault.spawn', { name: spec.label, exe: program, why: err?.message ?? String(err) });
    }

    const launchedAt = Date.now();
    this.child = child;
    view.exitCode = undefined;
    this.tracker.started();
    this.report('idle', resume ? keyed('note.resumed') : null, true);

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
      if (resume && exitCode !== 0 && Date.now() - launchedAt < RESUME_GRACE_MS) {
        this.print(`\r\n${AMBER}${this.env.say('session.resumeFailed')}${RESET}\r\n`);
        this.tracker.resumeRejected();
        this.start(false);
        return;
      }
      view.exitCode = exitCode;
      this.report('ended', keyed('note.exited', { code: exitCode }), true);
    });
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
    await this.halt();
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
  close(): Promise<void> {
    this.closed = true;
    return this.halt();
  }

  /** Stop the process. The promise settles when it is gone (or, should it cling on, after a while). */
  private halt(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.tracker.stop();
    if (!child) return this.gone;

    this.gone = new Promise((resolve) => {
      const timers = [setTimeout(resolve, EXIT_WAIT_MS)];
      // Windows ends the process at once; elsewhere kill() only hangs up, which a process may ignore.
      if (process.platform !== 'win32') timers.push(setTimeout(() => child.kill('SIGKILL'), HANGUP_GRACE_MS));
      child.onExit(() => {
        timers.forEach(clearTimeout);
        resolve();
      });
    });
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
