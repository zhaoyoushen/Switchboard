import { spawn, type ChildProcess } from 'node:child_process';
import type { Cli } from '../../common/model';
import { locate, needsCmdShell } from '../agents/which';
import { HOME, isFolder } from './places';

export interface CliRun {
  /** Exit code; -1 when the program could not be run at all. */
  code: number;
  out: string;
  err: string;
}

export const MINUTE = 60_000;

/** End a program together with whatever it started (git, for one), which would otherwise linger. */
export function killTree(child: Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'>) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    // Once it has ended (a descendant may still hold its output), its number may belong to another program.
    if (child.exitCode !== null || child.signalCode !== null) return;
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
    return;
  }
  try {
    // The group it was made the leader of; its number is not given away while anyone is left in it.
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

/** Run `claude …` or `codex …`, given by name or path, quietly and collect what it prints. Never rejects. */
export function runCli(cli: Cli | (string & {}), args: string[], options: { cwd?: string; timeoutMs?: number } = {}): Promise<CliRun> {
  const program = locate(cli);
  if (!program) return Promise.resolve({ code: -1, out: '', err: `${cli} CLI not found` });

  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' };
  if (cli === 'codex' && !env.GIT_CONFIG_COUNT) {
    // Codex clones marketplaces with git; deep trees hit "Filename too long" on Windows
    // unless long paths are on. Set it for this invocation only.
    Object.assign(env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.longpaths', GIT_CONFIG_VALUE_0: 'true' });
  }

  const viaShell = needsCmdShell(program);
  return new Promise((resolve) => {
    const child = spawn(viaShell ? `"${program}"` : program, args, {
      cwd: options.cwd && isFolder(options.cwd) ? options.cwd : HOME,
      env,
      shell: viaShell,
      windowsHide: true,
      detached: process.platform !== 'win32', // a process group of its own, see killTree
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const captured = { out: '', err: '' };
    child.stdout.setEncoding('utf8').on('data', (piece: string) => (captured.out += piece));
    child.stderr.setEncoding('utf8').on('data', (piece: string) => (captured.err += piece));

    // Answer right away: 'close' only comes once every descendant has let go of the output pipes.
    const deadline = setTimeout(() => {
      killTree(child);
      finish(-1, '\n[timeout]');
    }, options.timeoutMs ?? 10 * MINUTE);

    let settled = false;
    const finish = (code: number, extraErr = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve({ code, out: captured.out, err: captured.err + extraErr });
    };
    child.once('error', (failure) => finish(-1, `\n${failure.message}`));
    child.once('close', (code) => finish(code ?? -1));
  });
}

/** Remove colour codes and surrounding blank space. */
export function plain(output: string): string {
  return output.replace(/\x1b\[[\d;]*m/g, '').trim();
}

/**
 * JSON printed by a CLI in --json mode. Codex prints one (multi-line) document; Claude prints a
 * single JSON line, sometimes after other lines — so fall back to the last line that parses.
 */
export function jsonFrom(output: string): any {
  try {
    return JSON.parse(output);
  } catch {
    return lastJsonLine(output);
  }
}

export function lastJsonLine(output: string): any {
  const lines = output.split(/\r?\n/);
  for (let n = lines.length - 1; n >= 0; n--) {
    const line = lines[n].trim();
    if (line[0] !== '{' && line[0] !== '[') continue;
    try {
      return JSON.parse(line);
    } catch {
      // not this one
    }
  }
  return null;
}

/** When codex fails, stdout is empty and stderr holds "Error: …", possibly after WARNING lines. */
export function codexFailure(run: CliRun): string {
  const complaint = plain(run.err)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !/^warning:/i.test(line))
    .join('\n')
    .replace(/^error:\s*/i, '');
  return complaint || plain(run.out) || `exit ${run.code}`;
}
