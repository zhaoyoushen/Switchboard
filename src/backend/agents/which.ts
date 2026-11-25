import fs from 'node:fs';
import path from 'node:path';

const FRESH_FOR_MS = 30_000;
const remembered = new Map<string, { at: number; found: string }>();

function present(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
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
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
}

function extensions(): string[] {
  const listed = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toLowerCase());
  return listed.filter((e) => e.startsWith('.'));
}

/** Walk PATH ourselves. Native programs win over script shims (.cmd / .bat), wherever they sit in PATH. */
function walkPath(program: string): string {
  const suffixes = path.extname(program) ? [''] : extensions();
  const hits: string[] = [];
  for (const folder of searchFolders()) {
    for (const suffix of suffixes) {
      const candidate = path.join(folder, program + suffix);
      if (present(candidate)) hits.push(candidate);
    }
  }
  const withExt = (...wanted: string[]) => hits.find((hit) => wanted.includes(path.extname(hit).toLowerCase()));
  return withExt('.exe') ?? withExt('.cmd', '.bat') ?? hits[0] ?? '';
}

/** Full path of a program given by name or absolute path; '' when it cannot be found. */
export function locate(program: string): string {
  if (!program) return '';
  if (path.isAbsolute(program)) return present(program) ? program : '';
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

export const needsCmdShell = (file: string) => /\.(cmd|bat)$/i.test(file);
