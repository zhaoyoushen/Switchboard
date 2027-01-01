import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FRESH_FOR_MS = 30_000;
const onWindows = () => process.platform === 'win32';
/** Path rules of the platform we run on (looked up per call, so tests can pretend to be on the other one). */
const paths = () => (onWindows() ? path.win32 : path.posix);
const remembered = new Map<string, { at: number; found: string }>();

function present(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (!onWindows()) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    if (!onWindows()) return false;
    // App execution aliases (WindowsApps) cannot be stat'ed but do exist as links.
    try {
      return !fs.lstatSync(file).isDirectory();
    } catch {
      return false;
    }
  }
}

function searchFolders(): string[] {
  return (process.env.PATH ?? '')
    .split(paths().delimiter)
    .map((entry) => (onWindows() ? entry.trim().replace(/^"(.*)"$/, '$1') : entry))
    .filter(Boolean);
}

function extensions(): string[] {
  const listed = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toLowerCase());
  return listed.filter((e) => e.startsWith('.'));
}

/**
 * Walk PATH ourselves. On Windows, native programs win over script shims (.cmd / .bat), wherever they
 * sit in PATH; elsewhere the first executable of that name wins, as in a shell.
 */
function walkPath(program: string): string {
  const { extname, join } = paths();
  if (!onWindows()) return searchFolders().map((folder) => join(folder, program)).find(present) ?? '';
  const suffixes = extname(program) ? [''] : extensions();
  const hits: string[] = [];
  for (const folder of searchFolders()) {
    for (const suffix of suffixes) {
      const candidate = join(folder, program + suffix);
      if (present(candidate)) hits.push(candidate);
    }
  }
  const withExt = (...wanted: string[]) => hits.find((hit) => wanted.includes(extname(hit).toLowerCase()));
  return withExt('.exe') ?? withExt('.cmd', '.bat') ?? hits[0] ?? '';
}

/** "~", "~/bin/tool" as a shell would read it: there is no shell in between that does. */
export function expandHome(given: string): string {
  const inHome = onWindows() ? /^~([\\/]|$)/ : /^~(\/|$)/;
  return inHome.test(given) ? paths().join(os.homedir(), given.slice(2)) : given;
}

/** Full path of a program given by name or absolute path (or from ~/); '' when it cannot be found. */
export function locate(given: string): string {
  const program = expandHome(given);
  if (!program) return '';
  if (paths().isAbsolute(program)) return present(program) ? program : '';
  const known = remembered.get(program);
  if (known && Date.now() - known.at < FRESH_FOR_MS) return known.found;
  const found = walkPath(program);
  remembered.set(program, { at: Date.now(), found });
  return found;
}

/** Forget cached lookups, e.g. after the user may have installed something. */
export function forgetLocations() {
  remembered.clear();
}

export const needsCmdShell = (file: string) => onWindows() && /\.(cmd|bat)$/i.test(file);
