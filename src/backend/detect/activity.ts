import { keyed } from '../../common/locale';
import { MAX_SETTLE_MS } from '../../common/model';
import { EscapeScanner, type TermSignal } from '../terminal/escape';
import { Tracker, type SessionPort } from './tracker';

// Output that follows these events closely is the terminal talking to itself, not the agent working.
const AFTER_KEYSTROKE_MS = 250; // echo
const AFTER_RESIZE_MS = 700; // full redraw
const AFTER_START_MS = 1500; // banner
const AFTER_NOTICE_MS = 1500; // redraw that trails a notification

const RECENT_TEXT = 4000;
const PROMPT_WINDOW = 800;

/**
 * For agents without hooks. The agent counts as working while it keeps printing, and as done once it
 * has been silent for a while; a desktop notification (OSC) or a match of the "waiting" pattern
 * refines that.
 */
export class ActivityTracker extends Tracker {
  private readonly scanner = new EscapeScanner();
  private readonly waiting: RegExp | null;
  /** The agent says itself what it is doing: nothing is guessed. */
  protected exact = false;
  /** Nothing is judged before the user has submitted something. */
  private live = false;
  private deafUntil = 0;
  private recent = '';
  private settle: NodeJS.Timeout | null = null;

  constructor(port: SessionPort) {
    super(port);
    this.waiting = compile(port.spec.promptPattern);
  }

  started() {
    this.live = false;
    this.recent = '';
    this.deafFor(AFTER_START_MS);
  }

  resized() {
    this.deafFor(AFTER_RESIZE_MS);
  }

  typed(data: string) {
    this.deafFor(AFTER_KEYSTROKE_MS);
    const blocked = this.port.view.phase === 'blocked';
    if (!this.submits(data) && !(blocked && this.answers(data))) return;
    this.live = true;
    this.recent = ''; // what was asked before has been dealt with
    // Enter while blocked is the user approving or answering: the agent carries on.
    if (blocked) this.port.report('working', null);
    // Also when nothing more is heard: a question may follow at once, and pass for the echo.
    this.watchForSilence();
  }

  output(chunk: string) {
    const { text, signals } = this.scanner.scan(chunk);
    for (const signal of signals) this.heard(signal);
    if (text) this.recent = (this.recent + text).slice(-RECENT_TEXT);

    if (this.exact || !this.live || !chunk || Date.now() < this.deafUntil) return;
    const phase = this.port.view.phase;
    if (phase !== 'working' && phase !== 'blocked') this.port.report('working', null);
    this.watchForSilence();
  }

  /** Does this send something to the agent? (Not a pasted text or a line break: those begin with an escape.) */
  protected submits(data: string) {
    return /[\r\n]/.test(data) && !data.startsWith('\x1b');
  }

  /** Does this answer what the agent is waiting for? */
  protected answers(data: string) {
    return this.submits(data);
  }

  protected heard(signal: TermSignal) {
    if (signal.type === 'notice') this.noticed(signal.text);
    else if (signal.type === 'bell' && this.live) this.port.report('blocked', keyed('note.bell'), true);
  }

  protected turnEnded() {}

  stop() {
    if (this.settle) clearTimeout(this.settle);
    this.settle = null;
  }

  private deafFor(ms: number) {
    this.deafUntil = Math.max(this.deafUntil, Date.now() + ms);
  }

  /** (Re)start the countdown that ends the turn when no more output arrives. */
  private watchForSilence() {
    this.stop();
    this.settle = setTimeout(() => {
      this.settle = null;
      this.wentQuiet();
    }, Math.min(MAX_SETTLE_MS, Math.max(0, this.port.spec.settleMs)));
  }

  private wentQuiet() {
    const phase = this.port.view.phase;
    if (phase === 'blocked' || phase === 'ended') return;
    const question = this.pendingQuestion();
    if (question) this.port.report('blocked', { kind: 'plain', text: question.slice(0, 160) });
    else if (phase === 'working') this.port.report('finished');
    this.turnEnded();
  }

  /** The last line near the bottom of the screen that looks like a question, if any. */
  private pendingQuestion(): string | null {
    if (!this.waiting) return null;
    const bottom = this.recent.slice(-PROMPT_WINDOW);
    const hit = this.waiting.exec(bottom);
    if (!hit) return null;
    const lines = bottom.split('\n').map((line) => line.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i] && this.waiting.test(lines[i])) return lines[i];
    }
    return hit[0];
  }

  private noticed(raw: string) {
    const message = raw.trim().slice(0, 200);
    this.live = true;
    this.deafFor(AFTER_NOTICE_MS);
    if (this.waiting?.test(message)) {
      this.port.report('blocked', { kind: 'plain', text: message }, true);
      return;
    }
    this.port.report('finished', message ? { kind: 'plain', text: message } : undefined);
    this.turnEnded();
  }
}

function compile(source: string): RegExp | null {
  if (!source) return null;
  try {
    return new RegExp(source, 'i');
  } catch {
    return null;
  }
}
