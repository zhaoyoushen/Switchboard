import { keyed, type Note } from '../../common/locale';
import { codexThreadIn } from '../../common/model';
import { runCli } from '../extensions/cli';
import type { TermSignal } from '../terminal/escape';
import { ActivityTracker } from './activity';
import { recordedThread } from './codexRollout';

/**
 * Said on every start rather than in the agent's default arguments, which a user may have saved long ago.
 * Codex ignores settings it does not know.
 *  - notify while the terminal has the focus as well
 *  - Codex's usual title, followed by the id of the conversation on the screen. Single quotes: these need no
 *    quoting when the command line goes through cmd.exe.
 */
const SETTINGS = ['-c', 'tui.notification_condition=always', '-c', "tui.terminal_title=['activity','thread-title','project-name','thread-id']"];
/** The first version that puts the id in the title (0.130.0 does not). */
const NAMES_THREAD_SINCE = '0.131.0';

/** Keys that answer an approval. */
const ANSWER_KEY = /^[\r\x1byapdnc1-9]$/i;

/** The version of a Codex program, '' when it cannot be told. */
async function versionOf(exe: string): Promise<string> {
  const { out } = await runCli(exe, ['--version'], { timeoutMs: 10_000 });
  return /\d+\.\d+\.\d+/.exec(out)?.[0] ?? '';
}

const isOlder = (version: string, than: string) => version !== '' && version.localeCompare(than, 'en', { numeric: true }) < 0;

/**
 * Codex names the conversation it shows in the terminal title, at the start and whenever another one is opened.
 * That, checked against Codex's records, is the only thing relied on: folder and time cannot tell two sessions in
 * one folder apart. Without it (an older Codex, or a session saved by an earlier Switchboard) the user picks
 * from Codex's own list.
 *
 * Recent versions also announce what they are doing (OSC 7501); then nothing is guessed from the output.
 *
 * memo.thread: the id as far as the title shows it. memo.used: '' while that conversation is empty, so that
 * there is nothing to return to; '1' after that; absent in sessions of earlier versions.
 */
export class CodexTracker extends ActivityTracker {
  /** Codex's list of conversations is on the screen. */
  private choosing = false;
  /** The user has been told that another session has this conversation open as well, and has not reacted yet. */
  private sharing = false;
  /** The latest notification; the state it belongs to follows right after it. */
  private said = '';

  resumable() {
    return this.port.memo.used !== '';
  }

  launchArgs(resume: boolean) {
    if (!resume) this.resumeRejected();
    const id = resume && !this.holder() ? this.recordedHere() : null;
    this.choosing = resume && !id;
    return [...SETTINGS, ...(resume ? ['resume'] : []), ...(id ? [id] : [])];
  }

  resumeRejected() {
    this.port.view.resumeToken = '';
    Object.assign(this.port.memo, { thread: '', used: '' });
    this.port.save();
  }

  started() {
    super.started();
    if (this.choosing) this.askWhich();
  }

  typed(data: string) {
    if (this.choosing) {
      if (data === '\r' || data === '\x1b') this.chosen();
    } else if (!this.exact) {
      if (this.submits(data)) this.use();
      super.typed(data);
    }
  }

  protected answers(data: string) {
    return ANSWER_KEY.test(data);
  }

  protected heard(signal: TermSignal) {
    if (signal.type === 'title') this.showing(codexThreadIn(signal.text));
    else if (signal.type === 'state') this.stated(signal.state);
    else if (signal.type === 'notice' && this.exact) this.noted(signal.text.trim().slice(0, 200));
    else if (signal.type === 'notice') super.heard(signal);
  }

  protected turnEnded() {
    this.learnId();
  }

  // ── What Codex is doing ──

  private stated(state: string) {
    this.exact = true;
    this.stop();
    const { phase } = this.port.view;
    const note: Note | null = this.said ? { kind: 'plain', text: this.said } : null;
    if (state === 'working') {
      this.use();
      this.said = '';
      this.sharing = false;
      this.port.report('working', null);
    } else if (state === 'blocked') {
      if (phase !== 'blocked' || note) this.port.report('blocked', note);
    } else if (state === 'done' || state === 'idle') {
      if (this.choosing) this.chosen();
      else if (!this.sharing && (phase === 'working' || phase === 'blocked')) this.port.report('finished', note);
      this.learnId();
    }
  }

  private noted(message: string) {
    this.said = message;
    const { phase } = this.port.view;
    if (message && (phase === 'blocked' || phase === 'finished')) this.port.report(phase, { kind: 'plain', text: message });
  }

  // ── Which conversation it is ──

  private askWhich() {
    const holder = this.holder();
    if (holder !== null) return this.port.report('blocked', keyed('note.pickOther', { name: holder }));
    this.port.report('blocked', keyed('note.pickConversation'));
    void versionOf(this.port.spec.exe).then((version) => {
      if (this.choosing && isOlder(version, NAMES_THREAD_SINCE)) {
        this.port.report('blocked', keyed('note.pickUpgrade', { version: NAMES_THREAD_SINCE }));
      }
    });
  }

  private chosen() {
    this.choosing = false;
    this.port.report('idle', null);
  }

  private showing(thread: string | null) {
    if (!thread) return;
    if (this.choosing) this.chosen();
    const { memo, view } = this.port;
    if (memo.thread === thread) return this.learnId();
    memo.thread = thread;
    const record = recordedThread(thread, view.dir);
    memo.used = record ? '1' : '';
    view.resumeToken = record?.here ? record.id : '';
    this.port.save();

    // Depending on the version, Codex turns the second one away or lets both write to the same conversation.
    const holder = this.holder();
    if (holder !== null) this.port.report('blocked', keyed('note.sharedConversation', { name: holder }));
    else if (this.sharing) this.port.report('idle', null);
    this.sharing = holder !== null;
  }

  private use() {
    if (this.port.memo.used === '1') return;
    this.port.memo.used = '1';
    this.port.save();
  }

  /** The name of another running session with the same conversation. */
  private holder(): string | null {
    const { thread } = this.port.memo;
    return thread ? this.port.holderOf(thread) : null;
  }

  private recordedHere(): string | null {
    const { thread } = this.port.memo;
    const record = thread ? recordedThread(thread, this.port.view.dir) : null;
    return record?.here ? record.id : null;
  }

  /** The record appears with the first message, a moment after the title. */
  private learnId() {
    const { view, memo } = this.port;
    if (!memo.thread || view.resumeToken.startsWith(memo.thread)) return;
    const id = this.recordedHere();
    if (!id) return;
    view.resumeToken = id;
    this.port.save();
  }
}
