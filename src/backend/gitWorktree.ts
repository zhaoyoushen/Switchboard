import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export class WorktreeError extends Error {
  constructor(
    readonly code: 'not-a-repo' | 'git-failed',
    readonly detail: string,
  ) {
    super(detail);
  }
}

function git(cwd: string, ...args: string[]) {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return {
    ok: run.status === 0,
    out: (run.stdout ?? '').trim(),
    err: (run.stderr ?? '').trim() || run.error?.message || `git exited with ${run.status}`,
  };
}

/** A session title turned into something usable as a branch and folder name. */
export function branchNameFor(title: string): string {
  const cleaned = title
    .trim()
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
    .slice(0, 60);
  return cleaned || 'session';
}

/**
 * Make sure a worktree for `title` exists next to the repository that contains `dir`
 * (folder "<repo>-<branch>", branch "<branch>") and return its path. An existing folder is reused.
 */
export function worktreeFor(dir: string, title: string): string {
  const top = git(dir, 'rev-parse', '--show-toplevel');
  if (!top.ok || !top.out) throw new WorktreeError('not-a-repo', dir);

  const repo = path.normalize(top.out);
  const branch = branchNameFor(title);
  const folder = path.join(path.dirname(repo), `${path.basename(repo)}-${branch}`);
  if (fs.existsSync(folder)) return folder;

  const hasBranch = git(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`).ok;
  const added = hasBranch
    ? git(repo, 'worktree', 'add', folder, branch)
    : git(repo, 'worktree', 'add', '-b', branch, folder);
  if (!added.ok) throw new WorktreeError('git-failed', added.err);
  return folder;
}
