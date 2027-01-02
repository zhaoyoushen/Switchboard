import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathId } from '../extensions/places';

const DAY_MS = 24 * 60 * 60 * 1000;
const CLOCK_SLACK_MS = 5000;
const UUID_AT_END = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i;

const two = (n: number) => String(n).padStart(2, '0');

/** Codex files its rollouts under sessions/YYYY/MM/DD. */
function dayFolder(root: string, when: Date) {
  return path.join(root, String(when.getFullYear()), two(when.getMonth() + 1), two(when.getDate()));
}

/** The first line of a rollout is a JSON header that names the conversation and its working directory. */
function header(file: string): any {
  const handle = fs.openSync(file, 'r');
  try {
    const block = Buffer.alloc(16 * 1024);
    const length = fs.readSync(handle, block, 0, block.length, 0);
    const [firstLine] = block.toString('utf8', 0, length).split('\n', 1);
    const parsed = JSON.parse(firstLine);
    return parsed?.payload ?? parsed;
  } catch {
    return null;
  } finally {
    fs.closeSync(handle);
  }
}

/** `folder` in a form fit for comparing. Codex may record the folder behind a link, or the link. */
function folderId(folder: string): string {
  try {
    return pathId(fs.realpathSync.native(folder));
  } catch {
    return pathId(folder); // gone, or not on this machine
  }
}

/**
 * Find the Codex conversation started in `dir` at or after `since` (epoch ms) and return its id,
 * which `codex resume <id>` accepts. Looks at today's and yesterday's rollouts; null when none fits.
 * Conversations for which `taken` answers yes belong to other sessions and are passed over.
 */
export function latestRollout(dir: string, since: number, taken: (id: string) => boolean = () => false): string | null {
  try {
    const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
    const wanted = folderId(dir);
    let winner: { id: string; touched: number } | null = null;

    for (const folder of [dayFolder(root, new Date()), dayFolder(root, new Date(Date.now() - DAY_MS))]) {
      let names: string[];
      try {
        names = fs.readdirSync(folder);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith('.jsonl')) continue;
        const file = path.join(folder, name);
        const touched = fs.statSync(file).mtimeMs;
        if (touched < since - CLOCK_SLACK_MS || (winner && touched <= winner.touched)) continue;
        const head = header(file);
        if (typeof head?.cwd !== 'string' || folderId(head.cwd) !== wanted) continue;
        const id = typeof head.id === 'string' && head.id ? head.id : UUID_AT_END.exec(name)?.[1];
        if (id && !taken(id)) winner = { id, touched };
      }
    }
    return winner?.id ?? null;
  } catch {
    return null; // no luck: a restart simply opens a new conversation
  }
}
