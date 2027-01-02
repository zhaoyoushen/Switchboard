import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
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

const NAME_LIMIT = 60;

/** Made from the whole title, so that it is the same each time and differs between titles. */
function withMark(name: string, title: string): string {
  const mark = crypto.createHash('sha256').update(title).digest('hex').slice(0, 8);
  return `${cleanName(name, NAME_LIMIT - mark.length - 1) || 'session'}-${mark}`;
}

function cleanName(title: string, limit: number): string {
  return title
    .replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, '-')
    .replace(/\.{2,}/g, '.') // git allows neither "..", nor a dot at either end, nor ".lock"
    .replace(/^[-.]+/, '')
    .slice(0, limit)
    .replace(/[\ud800-\udbff]$/, '') // half a character, cut by the line above
    .replace(/(\.lock|[-.])+$/i, '');
}

const plainTitle = (title: string) => title.normalize('NFC').trim().replace(/\s+/g, ' ');

/**
 * A session title turned into something usable as a branch and folder name. Letters of any script are kept.
 * When more is lost than spaces (signs, emoji, the end of a long title), other titles could come out the
 * same: then a mark made from the whole title is added.
 */
export function branchNameFor(title: string): string {
  const plain = plainTitle(title);
  const name = cleanName(plain, NAME_LIMIT);
  return name && name === plain.replaceAll(' ', '-') ? name : withMark(name, plain);
}

/**
 * Is there a `folder` whose name ends in `name`, but for upper and lower case? (Where the file system ignores
 * case.) The start, the name of the repository, may be written either way and still mean the same folder.
 */
function otherCase(folder: string, name: string): boolean {
  if (!fs.existsSync(folder)) return false;
  const actual = path.basename(fs.realpathSync.native(folder)).normalize('NFC').slice(-name.length);
  return actual !== name && actual.toLowerCase() === name.toLowerCase();
}

const realId = (folder: string) => pathId(fs.realpathSync.native(folder));

/** What is at `target` itself, also when that is a link to nowhere. */
function entryAt(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

/**
 * Can a session for `branch` work in `folder`: is it the top of a worktree of the same repository as `repo`? The
 * main working folder is none: nothing there would be isolated. A link may lead to the worktree of another session,
 * so it has to be the one with this branch.
 */
async function isWorktreeOf(repo: string, folder: string, branch: string): Promise<boolean> {
  const identify = async (at: string) => {
    const [top, common, own] = await Promise.all(['--show-toplevel', '--git-common-dir', '--git-dir'].map((what) => git(at, 'rev-parse', what)));
    if (!top.ok || !common.ok || !own.ok) return null;
    return { top: realId(top.out), common: realId(path.resolve(at, common.out)), own: realId(path.resolve(at, own.out)) };
  };
  try {
    const [ours, theirs] = await Promise.all([identify(repo), identify(folder)]);
    if (!ours || !theirs || theirs.common !== ours.common || theirs.own === theirs.common || theirs.top !== realId(folder)) return false;
    return !entryAt(folder)?.isSymbolicLink() || (await git(folder, 'symbolic-ref', '--short', 'HEAD')).out === branch;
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
  const folderFor = (name: string) => path.join(path.dirname(repo), `${path.basename(repo)}-${name}`);
  let branch = branchNameFor(title);
  if (otherCase(folderFor(branch), branch)) branch = withMark(branch, plainTitle(title));
  const folder = folderFor(branch);
  if (entryAt(folder)) {
    if (await isWorktreeOf(repo, folder, branch)) return folder;
    throw new WorktreeError('folder-taken', folder);
  }

  const hasBranch = (await git(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`)).ok;
  const added = hasBranch
    ? await git(repo, 'worktree', 'add', folder, branch)
    : await git(repo, 'worktree', 'add', '-b', branch, folder);
  if (!added.ok) throw new WorktreeError('git-failed', added.err);
  return folder;
}
