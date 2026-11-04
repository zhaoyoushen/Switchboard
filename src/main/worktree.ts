import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { I18nKey } from '../shared/i18n';

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function slugify(name: string) {
  return (
    name
      .trim()
      .replace(/[^\w.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'session'
  );
}

/**
 * 为 ticket 创建 git worktree：<repo父目录>/<repo名>-<slug>，分支名 <slug>。
 * 已存在同名目录时直接复用。返回 worktree 路径。
 */
export function ensureWorktree(repoDir: string, name: string, L: (key: I18nKey, p?: Record<string, string>) => string): string {
  let top: string;
  try {
    top = git(repoDir, ['rev-parse', '--show-toplevel']);
  } catch {
    throw new Error(L('err.notGit', { dir: repoDir }));
  }
  top = path.normalize(top);
  const slug = slugify(name);
  const target = path.join(path.dirname(top), `${path.basename(top)}-${slug}`);
  if (fs.existsSync(target)) return target;

  let branchExists = true;
  try {
    git(top, ['rev-parse', '--verify', '--quiet', `refs/heads/${slug}`]);
  } catch {
    branchExists = false;
  }
  try {
    git(top, branchExists ? ['worktree', 'add', target, slug] : ['worktree', 'add', '-b', slug, target]);
  } catch (e: any) {
    throw new Error(L('err.worktree', { msg: e.stderr?.toString() || e.message }));
  }
  return target;
}
