import { needsCmdShell } from '../agents/which';

/**
 * Split an argument string the way a user would expect: whitespace separates,
 * and single or double quotes keep a value with spaces together (no escape characters, so
 * Windows paths survive untouched).
 */
export function tokenize(line: string | undefined): string[] {
  const tokens: string[] = [];
  let current = '';
  let open = false; // a token has started (it may still be empty, as in "")
  let quote = '';

  for (const ch of line ?? '') {
    if (quote) {
      if (ch === quote) quote = '';
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      open = true;
    } else if (/\s/.test(ch)) {
      if (open) tokens.push(current);
      current = '';
      open = false;
    } else {
      current += ch;
      open = true;
    }
  }
  if (open) tokens.push(current);
  return tokens;
}

/** Variables that would make a child believe it runs nested inside another Claude Code or inside Electron. */
const INHERITED_NOISE = [
  /^CLAUDECODE$/,
  /^CLAUDE_(PID|EFFORT)$/,
  /^CLAUDE_CODE_(CHILD_SESSION|SESSION_ID|SESSION_ATTENDED|ENTRYPOINT|EXECPATH|SSE_PORT)$/,
  /^CLAUDE_CODE_MESSAGING_/,
  /^ELECTRON_/,
];

/** Electron sets CHROME_DESKTOP to this on Linux. Browsers started by an agent would pass for Switchboard. */
const OWN_DESKTOP_ENTRY = 'switchboard.desktop';

export function childEnvironment(sessionId: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || INHERITED_NOISE.some((pattern) => pattern.test(name))) continue;
    env[name] = value;
  }
  if (env.CHROME_DESKTOP === OWN_DESKTOP_ENTRY) delete env.CHROME_DESKTOP;
  env.COLORTERM = 'truecolor';
  env.SWB_SESSION_ID = sessionId;
  return env;
}

function quoteForCmd(arg: string): string {
  if (arg !== '' && !/[\s"&|<>^()%!]/.test(arg)) return arg;
  return '"' + arg.split('"').join('""') + '"';
}

/**
 * What to hand to the pty. Batch shims (how npm installs CLIs such as codex) cannot be started
 * directly: they go through cmd.exe, with the whole command line passed as one verbatim string.
 */
export function commandLine(program: string, args: string[]): { file: string; args: string[] | string } {
  if (!needsCmdShell(program)) return { file: program, args };
  const joined = [program, ...args].map(quoteForCmd).join(' ');
  return { file: process.env.ComSpec || 'cmd.exe', args: `/d /s /c "${joined}"` };
}
