import crypto from 'node:crypto';
import fs from 'node:fs';
import { keyed, type Note } from '../../common/locale';
import { Tracker } from './tracker';

const PROMPT_PREVIEW = 120;

// Interrupting Claude, or turning down a permission with Esc, produces no hook event at all. Its terminal
// output does tell: the title goes back to the resting glyph. In a permission dialog it may be resting already;
// there, Claude's own sentence about the interruption counts as well. While Claude works that sentence proves
// nothing: an older one may just be drawn again.
// It is looked at only right after such a key, so nothing else is ever guessed from the output.
// Choosing "No" in a permission dialog is no different, but the same keys approve. Then the title shows at once
// that Claude is busy; only the sentence, without that, tells of a refusal.
const INTERRUPT_KEY = /^(\x1b|\x03)$/;
const RESTING_TITLE = /\x1b\][02];✳/;
const BUSY_TITLE = /\x1b\][02];(?!✳)/;
const INTERRUPTED = /Interrupted\s*·\s*What should Claude do/;
const INTERRUPT_WINDOW_MS = 3000;
/** Keys that answer a dialog: Enter, the number of a choice, Shift+Tab ("always allow"). */
const ANSWER_KEY = /^([\r1-9]|\x1b\[Z)$/;

/** Text as it reads on the screen: Claude moves the cursor instead of printing some of the spaces. */
const readable = (output: string) => output.replace(/\x1b\[\d*C/g, ' ').replace(/\x1b\[[\d;:?<>=]*[a-zA-Z]/g, '');

/** A tool that waits for the user, recognised by its name and what it was asked to do. */
interface Waiting {
  tool: string;
  answered: boolean;
}

/** The answers to a question are added to what the tool was asked to do: only the question stays the same. */
const callOf = ({ tool_name: tool, tool_input: input }: any) => JSON.stringify([tool, tool === 'AskUserQuestion' ? input?.questions : input]);

/**
 * Claude Code reports its own state through HTTP hooks, so nothing has to be guessed:
 * each hook event maps onto a phase.
 */
export class ClaudeTracker extends Tracker {
  /** The prompt of the turn in progress; shown again once a question or approval is out of the way. */
  private prompt: Note | null = null;
  /** Output since a key was pressed that may have ended the turn; null when none was, or it was too long ago. */
  private aftermath: string | null = null;
  /** That key answered a permission dialog. */
  private chose = false;
  private interruptedAt = 0;
  /** What the user is being asked about, oldest first. Other tools may run, and end, in the meantime. */
  private waiting: Waiting[] = [];

  private readonly reactions: Record<string, (event: any) => void> = {
    SessionStart: () => {
      if (!this.engaged()) this.port.report('idle');
    },

    UserPromptSubmit: (event) => {
      const said = String(event.prompt ?? '').split(/\s+/).filter(Boolean).join(' ');
      this.waiting = [];
      this.prompt = said ? { kind: 'prompt', text: said.slice(0, PROMPT_PREVIEW) } : null;
      this.port.report('working', this.prompt, true);
    },

    PreToolUse: (event) => {
      if (event.tool_name === 'AskUserQuestion') {
        this.waitFor(event);
        this.port.report('blocked', keyed('note.asking'), true);
      } else if (this.port.view.phase !== 'blocked') this.port.report('working');
    },

    PostToolUse: (event) => this.toolEnded(event),

    PermissionRequest: (event) => {
      this.waitFor(event);
      const note =
        event.tool_name === 'AskUserQuestion'
          ? keyed('note.asking')
          : keyed('note.permission', { tool: String(event.tool_name ?? 'tool') });
      this.port.report('blocked', note, true);
    },

    Notification: (event) => {
      const type = String(event.notification_type ?? '');
      const message = String(event.message ?? '');
      const phase = this.port.view.phase;
      if (type === 'idle_prompt' || /waiting for your input/i.test(message)) {
        // No Stop is sent when a turn ends on an API error: a minute later, this is what ends it.
        if (phase === 'working') this.port.report('finished');
      } else if (type === 'permission_prompt' || type === 'elicitation_dialog' || /permission|needs your/i.test(message)) {
        // PermissionRequest usually got here first with a more precise note: keep that one.
        const fresh = phase !== 'blocked' && message !== '';
        this.port.report('blocked', fresh ? { kind: 'plain', text: message } : undefined, true);
      }
    },

    // A tool that was approved and then failed: Claude carries on, unless the user cut it short.
    PostToolUseFailure: (event) => {
      if (event.is_interrupt === true) this.turnEnded();
      else this.toolEnded(event);
    },

    Stop: () => this.turnEnded(),
  };

  resumable() {
    const transcript = this.port.memo.transcript;
    return !!transcript && fs.existsSync(transcript);
  }

  launchArgs(resume: boolean) {
    const { view, memo } = this.port;
    // A fresh start although a transcript was recorded means that transcript is gone: change conversation id.
    if (!resume && memo.transcript) this.resumeRejected();
    if (!view.resumeToken) view.resumeToken = crypto.randomUUID();
    const identity = resume ? ['--resume', view.resumeToken] : ['--session-id', view.resumeToken];
    return [...identity, '--settings', this.port.hookConfig()];
  }

  resumeRejected() {
    this.port.memo.transcript = '';
    this.port.view.resumeToken = crypto.randomUUID();
    this.port.save();
  }

  typed(data: string) {
    const chose = ANSWER_KEY.test(data);
    if (chose) {
      const asked = this.waiting.find((call) => !call.answered);
      if (asked) asked.answered = true;
    }
    if (chose ? this.port.view.phase !== 'blocked' : !INTERRUPT_KEY.test(data) || !this.engaged()) return;
    this.chose = chose;
    this.aftermath = '';
    this.interruptedAt = Date.now();
  }

  output(chunk: string) {
    if (this.aftermath === null) return;
    this.aftermath += chunk;
    if (Date.now() - this.interruptedAt > INTERRUPT_WINDOW_MS || (this.chose && BUSY_TITLE.test(this.aftermath))) this.aftermath = null;
    else if ((!this.chose && RESTING_TITLE.test(this.aftermath)) || (this.port.view.phase === 'blocked' && INTERRUPTED.test(readable(this.aftermath)))) {
      this.aftermath = null;
      if (this.engaged()) this.turnEnded();
    }
  }

  hookEvent(event: any) {
    if (!event || typeof event !== 'object') return;
    this.rememberConversation(event);
    this.reactions[String(event.hook_event_name ?? '')]?.(event);
  }

  private waitFor(event: any) {
    const tool = callOf(event);
    if (!this.waiting.some((call) => call.tool === tool && !call.answered)) this.waiting.push({ tool, answered: false });
  }

  /**
   * Claude goes on, unless another tool still waits for the user. One that was answered does not count as
   * waiting although its own end was not seen: a refused tool has none, and an approved one may have been edited.
   */
  private toolEnded(event: any) {
    const own = this.waiting.findIndex((call) => call.tool === callOf(event));
    if (own >= 0) this.waiting.splice(own, 1);
    if (this.waiting.some((call) => !call.answered)) return;
    this.waiting = [];
    this.port.report('working', this.noteAfterBlock());
  }

  private turnEnded() {
    this.waiting = [];
    this.port.report('finished', this.noteAfterBlock());
  }

  /** Claude's session id and transcript change after /clear; keep them current for the next --resume. */
  private rememberConversation(event: any) {
    const { view, memo } = this.port;
    let dirty = false;
    if (typeof event.session_id === 'string' && event.session_id && event.session_id !== view.resumeToken) {
      view.resumeToken = event.session_id;
      dirty = true;
    }
    if (typeof event.transcript_path === 'string' && event.transcript_path && event.transcript_path !== memo.transcript) {
      memo.transcript = event.transcript_path;
      dirty = true;
    }
    if (dirty) this.port.save();
  }

  private engaged() {
    const phase = this.port.view.phase;
    return phase === 'working' || phase === 'blocked';
  }

  /** Leaving the blocked phase puts the prompt back on the card; otherwise the note stays as it is. */
  private noteAfterBlock(): Note | null | undefined {
    return this.port.view.phase === 'blocked' ? this.prompt : undefined;
  }
}
