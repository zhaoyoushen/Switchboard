import crypto from 'node:crypto';
import fs from 'node:fs';
import { keyed, type Note } from '../../common/locale';
import { Tracker } from './tracker';

const PROMPT_PREVIEW = 120;

/**
 * Claude Code reports its own state through HTTP hooks, so nothing has to be guessed:
 * each hook event maps onto a phase.
 */
export class ClaudeTracker extends Tracker {
  /** The prompt of the turn in progress; shown again once a question or approval is out of the way. */
  private prompt: Note | null = null;

  private readonly reactions: Record<string, (event: any) => void> = {
    SessionStart: () => {
      if (!this.engaged()) this.port.report('idle');
    },

    UserPromptSubmit: (event) => {
      const said = String(event.prompt ?? '').split(/\s+/).filter(Boolean).join(' ');
      this.prompt = said ? { kind: 'prompt', text: said.slice(0, PROMPT_PREVIEW) } : null;
      this.port.report('working', this.prompt, true);
    },

    PreToolUse: (event) => {
      if (event.tool_name === 'AskUserQuestion') this.port.report('blocked', keyed('note.asking'), true);
      else if (this.port.view.phase !== 'blocked') this.port.report('working');
    },

    PostToolUse: () => {
      this.port.report('working', this.noteAfterBlock());
    },

    PermissionRequest: (event) => {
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
        // Interrupting with Esc produces no Stop event; the idle prompt is what ends the turn then.
        if (phase === 'working') this.port.report('finished');
      } else if (type === 'permission_prompt' || type === 'elicitation_dialog' || /permission|needs your/i.test(message)) {
        // PermissionRequest usually got here first with a more precise note: keep that one.
        const fresh = phase !== 'blocked' && message !== '';
        this.port.report('blocked', fresh ? { kind: 'plain', text: message } : undefined, true);
      }
    },

    Stop: () => {
      this.port.report('finished', this.noteAfterBlock());
    },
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

  hookEvent(event: any) {
    if (!event || typeof event !== 'object') return;
    this.rememberConversation(event);
    this.reactions[String(event.hook_event_name ?? '')]?.(event);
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
