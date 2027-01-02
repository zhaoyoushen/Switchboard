import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathId } from '../extensions/places';

const ROLLOUT = /^rollout-.*?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i;
const NEWLINE = 0x0a;
/** The header holds Codex's instructions to the model as well: over 20 KB in the versions seen so far. */
const HEADER_LIMIT = 4 * 1024 * 1024;

/** The first line of a rollout is a JSON header that names the conversation and its working directory. */
function header(file: string): any {
  const handle = fs.openSync(file, 'r');
  try {
    const blocks: Buffer[] = [];
    for (let total = 0; total < HEADER_LIMIT; ) {
      const block = Buffer.alloc(64 * 1024);
      const length = fs.readSync(handle, block, 0, block.length, null);
      const end = block.subarray(0, length).indexOf(NEWLINE);
      blocks.push(block.subarray(0, end < 0 ? length : end));
      if (end >= 0 || length === 0) break;
      total += length;
    }
    const parsed = JSON.parse(Buffer.concat(blocks).toString('utf8'));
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

/** Files named like rollouts of a conversation whose id begins with `start`, as [id, file]. */
function* rollouts(folder: string, start: string, depth = 3): Generator<[id: string, file: string]> {
  let names: string[];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return; // not a folder, or gone
  }
  for (const name of names) {
    const entry = path.join(folder, name);
    if (depth > 0) yield* rollouts(entry, start, depth - 1);
    const id = depth === 0 && ROLLOUT.exec(name)?.[1].toLowerCase();
    if (id && id.startsWith(start)) yield [id, entry];
  }
}

export interface RecordedThread {
  /** The full id, which `codex resume <id>` accepts. */
  id: string;
  /** Was it started in the folder asked about? */
  here: boolean;
}

/**
 * The Codex conversation whose id begins with `start`. Codex files them as
 * sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl from the first message on. Null when there is none, when the
 * file does not say the same as its name, or when `start` fits several.
 */
export function recordedThread(start: string, dir: string): RecordedThread | null {
  try {
    const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
    const found = new Map(rollouts(root, start.toLowerCase()));
    if (found.size !== 1) return null;
    const [[id, file]] = found;
    const head = header(file);
    if (typeof head?.cwd !== 'string' || String(head.id).toLowerCase() !== id) return null;
    return { id, here: folderId(head.cwd) === folderId(dir) };
  } catch {
    return null;
  }
}
