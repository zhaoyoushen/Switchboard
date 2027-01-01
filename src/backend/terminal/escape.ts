/** Things an agent can say through the terminal besides printing text. */
export type TermSignal = { type: 'notice'; text: string } | { type: 'title'; text: string } | { type: 'state'; state: string } | { type: 'bell' };

const ESC = 0x1b;
const BEL = 0x07;
const OSC_LIMIT = 8192;

const enum Mode {
  Text,
  /** Just saw ESC. */
  Escape,
  /** ESC followed by intermediate bytes, e.g. ESC ( B. */
  EscapeTail,
  /** ESC [ … */
  Control,
  /** ESC ] … (terminated by BEL or ESC \) */
  Command,
  CommandEscape,
  /** DCS / SOS / PM / APC strings, ignored up to ESC \ */
  Opaque,
  OpaqueEscape,
}

/**
 * Reads raw terminal output one character at a time and separates it into readable text and signals.
 * The scanner keeps its position between calls, so sequences split across chunks are handled naturally.
 *
 * Signals: OSC 9 (Windows Terminal / iTerm) and OSC 777;notify desktop notifications, and the bell.
 * OSC 9;<number>… are sub-commands (9;4 progress, 9;9 working directory), not notifications.
 * OSC 0 and 2 set the title. OSC 7501;state=<state>:… is how Codex says what it is doing.
 */
export class EscapeScanner {
  private mode = Mode.Text;
  private command = '';
  private afterReturn = false;

  scan(chunk: string): { text: string; signals: TermSignal[] } {
    const signals: TermSignal[] = [];
    let text = '';
    let rang = false;

    for (let i = 0; i < chunk.length; i++) {
      const code = chunk.charCodeAt(i);
      switch (this.mode) {
        case Mode.Text:
          if (code === ESC) this.mode = Mode.Escape;
          else if (code === BEL) rang = true;
          else if (code === 0x0d) text += '\n'; // a bare CR redraws the line: treat it as a break
          else if (code === 0x0a) text += this.afterReturn ? '' : '\n';
          else if (code === 0x09) text += '\t';
          else if (code >= 0x20 && code !== 0x7f) text += chunk[i];
          this.afterReturn = code === 0x0d;
          break;

        case Mode.Escape:
          if (code === 0x5b) this.mode = Mode.Control;
          else if (code === 0x5d) this.beginCommand();
          else if (code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f) this.mode = Mode.Opaque;
          else if (code >= 0x20 && code <= 0x2f) this.mode = Mode.EscapeTail;
          else if (code !== ESC) this.mode = Mode.Text;
          break;

        case Mode.EscapeTail:
          if (code < 0x20 || code > 0x2f) this.mode = code === ESC ? Mode.Escape : Mode.Text;
          break;

        case Mode.Control:
          // parameters 0x30–0x3f and intermediates 0x20–0x2f continue the sequence; anything else ends it
          if (code < 0x20 || code > 0x3f) this.mode = code === ESC ? Mode.Escape : Mode.Text;
          break;

        case Mode.Command:
          if (code === BEL) this.endCommand(signals);
          else if (code === ESC) this.mode = Mode.CommandEscape;
          else if (this.command.length <= OSC_LIMIT) this.command += chunk[i];
          break;

        case Mode.CommandEscape:
          if (code === 0x5c) this.endCommand(signals);
          else {
            // not a terminator: the command is malformed, drop it and treat this as a new escape
            this.mode = Mode.Escape;
            i--;
          }
          break;

        case Mode.Opaque:
          if (code === ESC) this.mode = Mode.OpaqueEscape;
          break;

        case Mode.OpaqueEscape:
          this.mode = code === 0x5c ? Mode.Text : code === ESC ? Mode.OpaqueEscape : Mode.Opaque;
          break;
      }
    }

    if (rang) signals.push({ type: 'bell' });
    return { text, signals };
  }

  private beginCommand() {
    this.mode = Mode.Command;
    this.command = '';
  }

  private endCommand(signals: TermSignal[]) {
    this.mode = Mode.Text;
    if (this.command.length <= OSC_LIMIT) {
      const signal = signalIn(this.command);
      if (signal) signals.push(signal);
    }
    this.command = '';
  }
}

function signalIn(command: string): TermSignal | null {
  const semi = command.indexOf(';');
  const selector = semi < 0 ? command : command.slice(0, semi);
  const payload = semi < 0 ? '' : command.slice(semi + 1);

  if (selector === '9' && semi >= 0) {
    const first = payload.split(';', 1)[0];
    return /^\d+$/.test(first) ? null : { type: 'notice', text: payload };
  }
  if (selector === '777' && payload.startsWith('notify;')) {
    const [title = '', ...body] = payload.slice('notify;'.length).split(';');
    return { type: 'notice', text: [title, body.join(';')].filter(Boolean).join(': ') };
  }
  if (selector === '0' || selector === '2') return { type: 'title', text: payload };
  if (selector === '7501') {
    const state = /(?:^|:)state=(\w+)/.exec(payload)?.[1];
    return state ? { type: 'state', state } : null;
  }
  return null;
}
