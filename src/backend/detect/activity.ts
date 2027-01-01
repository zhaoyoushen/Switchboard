import { keyed } from '../../common/locale';
import { EscapeScanner } from '../terminal/escape';
import { latestRollout } from './codexRollout';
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
 * refines that. With `codex` set, bells are ignored and the Codex conversation id is looked up
 * so the session can be resumed.
 */
export class ActivityTracker extends Tracker {
  private readonly scanner = new EscapeScanner();
  private readonly waiting: RegExp | null;
  /** Nothing is judged before the user has submitted something. */
  private live = false;
  private bornAt = 0;
  private deafUntil = 0;
  private recent = '';
  private settle: NodeJS.Timeout | null = null;

  constructor(
    port: SessionPort,
    private readonly codex: boolean,
  ) {
    super(port);
    this.waiting = compile(port.spec.promptPattern);
  }

  resumable() {
    return this.codex && this.port.view.resumeToken !== '';
  }

  launchArgs(resume: boolean) {
    return resume && this.resumable() ? ['resume', this.port.view.resumeToken] : [];
  }

  resumeRejected() {
    this.port.view.resumeToken = '';
    this.port.save();
  }

  started() {
    this.live = false;
    this.recent = '';
    this.bornAt = Date.now();
    this.deafFor(AFTER_START_MS);
  }

  resized() {
    this.deafFor(AFTER_RESIZE_MS);
  }

  typed(data: string) {
    this.deafFor(AFTER_KEYSTROKE_MS);
    if (!/[\r\n]/.test(data)) return;
    this.live = true;
    // Enter while blocked is the user approving or answering: the agent carries on.
    if (this.port.view.phase === 'blocked') {
      this.port.report('working', null);
      this.watchForSilence();
    }
  }

  output(chunk: string) {
    const { text, signals } = this.scanner.scan(chunk);
    for (const signal of signals) {
      if (signal.type === 'notice') this.noticed(signal.text);
      else if (!this.codex && this.live) this.port.report('blocked', keyed('note.bell'), true);
    }
    if (text) this.recent = (this.recent + text).slice(-RECENT_TEXT);

    if (!this.live || !chunk || Date.now() < this.deafUntil) return;
    const phase = this.port.view.phase;
    if (phase !== 'working' && phase !== 'blocked') this.port.report('working', null);
    this.watchForSilence();
  }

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
    }, Math.max(0, this.port.spec.settleMs));
  }

  private wentQuiet() {
    if (this.port.view.phase !== 'working') return;
    const question = this.pendingQuestion();
    if (question) this.port.report('blocked', { kind: 'plain', text: question.slice(0, 160) });
    else this.port.report('finished');
    this.captureCodexId();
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
    this.captureCodexId();
  }

  private captureCodexId() {
    if (!this.codex || this.port.view.resumeToken) return;
    const id = latestRollout(this.port.view.dir, this.bornAt, (token) => this.port.tokenTaken(token));
    if (!id) return;
    this.port.view.resumeToken = id;
    this.port.save();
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
