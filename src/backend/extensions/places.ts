import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Where Claude Code and Codex keep skills and plugins.

export const HOME = os.homedir();

/** Both CLIs can be told to live elsewhere; sessions inherit these variables, so look where they do. */
export const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
export const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');

export const CLAUDE_PLUGINS = path.join(CLAUDE_HOME, 'plugins');
export const PERSONAL_SKILLS = path.join(CLAUDE_HOME, 'skills');
/** Skills synced from claude.ai live inside the personal folder, one sub-folder per account. */
export const CLOUD_SKILLS = path.join(PERSONAL_SKILLS, 'synced');

/**
 * Codex reads skills (same SKILL.md format, the open Agent Skills standard) from ~/.agents/skills and
 * <repo>/.agents/skills. ~/.codex/skills is not documented, but Codex's own installer writes there.
 */
export const SHARED_SKILLS = path.join(HOME, '.agents', 'skills');
export const CODEX_SKILL_FOLDERS = [SHARED_SKILLS, path.join(CODEX_HOME, 'skills')];

/** plugins/cache/<marketplace>/<plugin>/<version> */
export const CODEX_PLUGIN_CACHE = path.join(CODEX_HOME, 'plugins', 'cache');
/** Checked-out copies of git marketplaces. */
export const CODEX_MARKET_CLONES = path.join(CODEX_HOME, '.tmp', 'marketplaces');

export const SKILL_DOC = 'SKILL.md';

// Small file-system helpers that never throw.

export function loadJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

export function loadText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

export function isFolder(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** Why no program can be started in `target`, as a text key; null when one can. */
export function folderFault(target: string): 'fault.noDir' | 'fault.notFolder' | 'fault.noEntry' | null {
  try {
    if (!fs.statSync(target).isDirectory()) return 'fault.notFolder';
    fs.accessSync(target, fs.constants.X_OK);
    return null;
  } catch (err: any) {
    return err?.code === 'EACCES' || err?.code === 'EPERM' ? 'fault.noEntry' : 'fault.noDir';
  }
}

/** Visible sub-folders of `parent`, as full paths. */
export function childFolders(parent: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(parent, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name[0] !== '.') found.push(path.join(parent, entry.name));
  }
  return found;
}

export function countFiles(folder: string, extension: string): number {
  try {
    return fs.readdirSync(folder).reduce((n, name) => n + (name.endsWith(extension) ? 1 : 0), 0);
  } catch {
    return 0;
  }
}

/** A form of a path fit for comparing: absolute, no trailing separator, lower case where case is ignored. */
export function pathId(target: string): string {
  if (process.platform === 'linux') return path.posix.resolve(target);
  return path.resolve(target).replace(/[\\/]+$/, '').toLowerCase();
}
