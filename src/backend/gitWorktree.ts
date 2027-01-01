import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathId } from './extensions/places';

export class WorktreeError extends Error {
  constructor(
    readonly code: 'not-a-repo' | 'folder-taken' | 'git-failed',
    readonly detail: string,
  ) {
    super(detail);
  }
}

interface GitRun {
  ok: boolean;
  out: string;
  err: string;
}

/** Checking out a large repository takes a while: never make the whole app wait for it. Never rejects. */
function git(cwd: string, ...args: string[]): Promise<GitRun> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: Infinity }, (failure, stdout, stderr) => {
      resolve({ ok: !failure, out: stdout.trim(), err: stderr.trim() || (failure?.message ?? '') });
    });
  });
}

/** A session title turned into something usable as a branch and folder name. Letters of any script are kept. */
export function branchNameFor(title: string): string {
  const cleaned = title
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, '-')
    .replace(/\.{2,}/g, '.') // git allows neither "..", nor a dot at either end, nor ".lock"
    .replace(/^[-.]+/, '')
    .slice(0, 60)
    .replace(/[\ud800-\udbff]$/, '') // half a character, cut by the line above
    .replace(/(\.lock|[-.])+$/i, '');
  return cleaned || 'session';
}

const realId = (folder: string) => pathId(fs.realpathSync.native(folder));

/** Is `folder` the top of a worktree that belongs to the same repository as `repo`? */
async function isWorktreeOf(repo: string, folder: string): Promise<boolean> {
  const identify = async (at: string) => {
    const [top, common] = await Promise.all([git(at, 'rev-parse', '--show-toplevel'), git(at, 'rev-parse', '--git-common-dir')]);
    return top.ok && common.ok ? { top: realId(top.out), common: realId(path.resolve(at, common.out)) } : null;
  };
  try {
    const [ours, theirs] = await Promise.all([identify(repo), identify(folder)]);
    return !!ours && !!theirs && theirs.common === ours.common && theirs.top === realId(folder);
  } catch {
    return false; // a file, or a folder that cannot be read
  }
}

/**
 * Make sure a worktree for `title` exists next to the repository that contains `dir`
 * (folder "<repo>-<branch>", branch "<branch>") and return its path. A worktree made earlier is reused;
 * anything else of that name is left alone and reported as 'folder-taken'.
 */
export async function worktreeFor(dir: string, title: string): Promise<string> {
  const top = await git(dir, 'rev-parse', '--show-toplevel');
  if (!top.ok || !top.out) throw new WorktreeError('not-a-repo', dir);

  const repo = path.normalize(top.out);
  const branch = branchNameFor(title);
  const folder = path.join(path.dirname(repo), `${path.basename(repo)}-${branch}`);
  if (fs.existsSync(folder)) {
    if (await isWorktreeOf(repo, folder)) return folder;
    throw new WorktreeError('folder-taken', folder);
  }

  const hasBranch = (await git(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`)).ok;
  const added = hasBranch
    ? await git(repo, 'worktree', 'add', folder, branch)
    : await git(repo, 'worktree', 'add', '-b', branch, folder);
  if (!added.ok) throw new WorktreeError('git-failed', added.err);
  return folder;
}
