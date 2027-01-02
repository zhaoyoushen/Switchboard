import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CUSTOM_AGENT_TEMPLATE, DEFAULT_PREFS, VIEW_MODES, type AgentSpec, type AgentTweak, type DetectorKind, type Prefs, type ViewMode } from '../common/model';

/** What is remembered about a session between runs. */
export interface SavedSession {
  id: string;
  agent: string;
  title: string;
  dir: string;
  resumeToken: string;
  /** Free-form notes owned by the status tracker (e.g. Claude's transcript path). */
  memo: Record<string, string>;
  born: number;
  extraArgs: string;
}

/** A start on which something saved earlier could not be used, or was found again, and what was done about it. All names are full paths. */
export interface StateTrouble {
  file: string;
  /** unusable: damaged or from a newer version · unreadable: cannot be read at all · missing: gone, though a copy is there · none: the file is sound, this is only about earlier copies */
  why: 'unusable' | 'unreadable' | 'missing' | 'none';
  /** Where an unusable file was kept; null when there is no such copy. */
  keptAs: string | null;
  /** The earlier file the sessions and settings were taken from; null when there was none. */
  source: string | null;
  /** Earlier copies that were needed and cannot be read: where each of them is now. Their sessions are not in the list. */
  unread: string[];
  /** Such copies that can be read again: their sessions are back. The files are still there. */
  recovered: string[];
  /** off: nothing is written in this run, to protect the file · failing: writing was tried and did not work */
  saving: 'on' | 'off' | 'failing';
}

const SCHEMA = 2;
const FILE_NAME = 'switchboard.json';
const WRITE_DELAY_MS = 250;
/** In the names of copies whose sessions are still to be added, and of those where that is done. */
const WAITING = '.bak-waiting-';
const RESTORED = '.bak-restored-';

interface Disk {
  schema: number;
  prefs: Prefs;
  sessions: SavedSession[];
}

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

const READ_TRIES = 5;
const READ_PAUSE_MS = 100;

/**
 * The state in `file`. Without one, `why` tells a file that is not there from one whose content is of no use
 * and from one that cannot be read, which says nothing about its content. A virus scanner or a sync
 * program may hold a file for a moment, so reading is tried a few times.
 */
function readDisk(file: string): { disk: Partial<Disk> } | { disk?: undefined; why: 'missing' | 'unusable' | 'unreadable' } {
  let content = '';
  for (let tries = 1; ; tries++) {
    try {
      content = fs.readFileSync(file, 'utf8');
      break;
    } catch (err: any) {
      if (err?.code === 'ENOENT') return { why: 'missing' };
      if (tries === READ_TRIES) {
        console.error(`[vault] could not read ${path.basename(file)}`, err);
        return { why: 'unreadable' };
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, READ_PAUSE_MS);
    }
  }
  try {
    const disk = JSON.parse(content);
    if (disk?.schema === SCHEMA) return { disk };
  } catch {
    // damaged
  }
  return { why: 'unusable' };
}

const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback);

/**
 * Preferences and the session list, kept in one JSON file inside the user-data folder.
 * Changes are written a moment later, in one go, through a temp file.
 *
 * A file that cannot be used (damaged, or written by a newer version) is copied to another name before
 * anything is written, and the copy made at the last good start takes its place. When it cannot be copied, or
 * cannot even be read, nothing is written at all: the file may hold more than we know.
 * The copy of the last good start is replaced only by a state that was read successfully.
 *
 * When that copy is needed but cannot be read, it is renamed before anything is written, so that later starts
 * do not replace it. Every start looks for copies renamed that way, and adds the sessions of those that can be read
 * again. A copy that cannot be renamed either is left alone, and nothing is written.
 */
export class Vault {
  private current: Prefs = structuredClone(DEFAULT_PREFS);
  private roster: SavedSession[] = [];
  private timer: NodeJS.Timeout | null = null;
  private sealed = false;
  private readonly file: string;
  /** Set when the state file was of no use, or gone: the user should be told. */
  readonly trouble: StateTrouble | null = null;

  /** @param olderFiles state files of earlier versions, tried in order when no current file exists */
  constructor(folder: string, olderFiles: string[] = []) {
    fs.mkdirSync(folder, { recursive: true });
    this.file = path.join(folder, FILE_NAME);

    const backup = `${this.file}.bak`;
    const found = readDisk(this.file);
    const earlier = found.disk ? found : readDisk(backup);
    if (earlier.disk) this.adopt(earlier.disk.prefs, earlier.disk.sessions);
    if (found.disk) {
      attempt('back up the state', () => {
        // in two steps: on a full disk, copying would leave half a file where a good one was
        fs.copyFileSync(this.file, `${backup}.part`);
        fs.renameSync(`${backup}.part`, backup);
      });
    }

    const unread: string[] = [];
    const recovered: string[] = [];
    for (const copy of this.waitingCopies()) {
      const { disk } = readDisk(copy);
      if (disk) this.merge(disk);
      (disk ? recovered : unread).push(copy);
    }

    let keptAs: string | null = null;
    if (!found.disk) {
      let exposed = false;
      if (!earlier.disk && earlier.why === 'unreadable') {
        // an unreadable state file keeps this run from writing, so that the copy is safe where it is
        const moved = found.why === 'unreadable' ? null : this.moveAside(backup);
        exposed = !moved;
        unread.push(moved ?? backup);
      }
      if (found.why === 'unusable' && !exposed) keptAs = this.keepAside();
      this.sealed = exposed || (found.why !== 'missing' && !keptAs);
    }

    let source = found.disk ? null : earlier.disk ? backup : (recovered[0] ?? null);
    for (const candidate of found.disk || source || unread.length ? [] : olderFiles) {
      const old = readJson(candidate);
      if (!old) continue;
      const converted = convertV1(old);
      this.adopt(converted.prefs, converted.sessions);
      source = candidate;
      break;
    }

    const why = found.disk ? 'none' : found.why;
    const told = (!found.disk && (found.why !== 'missing' || !!earlier.disk)) || unread.length > 0 || recovered.length > 0;
    // at once: the next start must find this, not the unusable file again
    const saved = !((told && !found.disk) || source || recovered.length) || attempt('save', () => this.writeNow());
    if (!told) return;
    if (saved && !this.sealed) {
      // the sessions are in the state file now; adding them again would bring back those deleted from here on
      for (const [n, copy] of recovered.entries()) {
        const done = copy.replace(WAITING, RESTORED);
        if (!attempt('rename a restored copy', () => fs.renameSync(copy, done))) continue;
        recovered[n] = done;
        if (source === copy) source = done;
      }
    }
    this.trouble = { file: this.file, why, keptAs, source, unread, recovered, saving: this.sealed ? 'off' : saved ? 'on' : 'failing' };
  }

  get prefs(): Prefs {
    return this.current;
  }

  get sessions(): readonly SavedSession[] {
    return this.roster;
  }

  patchPrefs(patch: Partial<Prefs>): Prefs {
    this.current = { ...this.current, ...patch };
    this.touch();
    return this.current;
  }

  putSession(entry: SavedSession) {
    const at = this.roster.findIndex((s) => s.id === entry.id);
    if (at < 0) this.roster.push(entry);
    else this.roster[at] = entry;
    this.touch();
  }

  dropSession(id: string) {
    const before = this.roster.length;
    this.roster = this.roster.filter((s) => s.id !== id);
    if (this.roster.length !== before) this.touch();
  }

  /** Write one last time. Later changes are ignored: by then another instance may own the file. */
  close() {
    attempt('save', () => this.writeNow());
    this.sealed = true;
  }

  /** Write immediately. */
  writeNow() {
    if (this.sealed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const disk: Disk = { schema: SCHEMA, prefs: this.current, sessions: this.roster };
    const scratch = `${this.file}.part`;
    // flush: otherwise a power cut can leave the new name pointing at an empty file
    fs.writeFileSync(scratch, JSON.stringify(disk, null, 2), { flush: true });
    fs.renameSync(scratch, this.file);
  }

  private touch() {
    if (this.sealed) return;
    this.timer ??= setTimeout(() => {
      this.timer = null;
      attempt('save', () => this.writeNow());
    }, WRITE_DELAY_MS);
  }

  /**
   * The name of the copy, or null when none could be made. Renaming instead is no way out: with a full disk
   * nothing could then be written in its place, and the next start would find no state file at all.
   */
  private keepAside(): string | null {
    const aside = `${this.file}.unreadable-${Date.now()}`;
    console.error(`[vault] ${FILE_NAME} cannot be used; keeping it as ${path.basename(aside)}`);
    if (attempt('copy the unusable state', () => fs.copyFileSync(this.file, aside))) return aside;
    attempt('remove half a copy', () => fs.rmSync(aside, { force: true }));
    return null;
  }

  /** Copies that could not be read when they were needed, the latest first. */
  private waitingCopies(): string[] {
    const folder = path.dirname(this.file);
    let names: string[] = [];
    attempt('look for earlier copies', () => (names = fs.readdirSync(folder)));
    return names
      .filter((name) => name.startsWith(FILE_NAME + WAITING))
      .sort()
      .reverse()
      .map((name) => path.join(folder, name));
  }

  /** Renaming works without reading, unlike copying. The new name, or null when that failed too. */
  private moveAside(backup: string): string | null {
    let stamp = Date.now();
    while (fs.existsSync(`${this.file}${WAITING}${stamp}`)) stamp++;
    const aside = `${this.file}${WAITING}${stamp}`;
    return attempt('rename the unreadable copy', () => fs.renameSync(backup, aside)) ? aside : null;
  }

  /** Add what an earlier copy has. Where both have a say, what is here now was chosen later and stays. */
  private merge(copy: Partial<Disk>) {
    const { current: now, roster } = this;
    this.adopt(copy.prefs, copy.sessions);
    const old = this.current;
    const known = new Set(roster.map((s) => s.id));
    this.roster = [...this.roster.filter((s) => !known.has(s.id)), ...roster];
    const changed = Object.entries(now).filter(([name, value]) => !isDeepStrictEqual(value, DEFAULT_PREFS[name as keyof Prefs]));
    this.current = {
      ...old,
      ...Object.fromEntries(changed),
      locale: old.locale || now.locale, // without one, the system's was filled in: not a choice
      userAgents: [...old.userAgents.filter((a) => !now.userAgents.some((b) => b.id === a.id)), ...now.userAgents],
      stockTweaks: { ...old.stockTweaks, ...now.stockTweaks },
      extraProjects: [...new Set([...old.extraProjects, ...now.extraProjects])],
      sessionOrder: [...new Set([...old.sessionOrder, ...now.sessionOrder])],
    };
  }

  private adopt(prefs: unknown, sessions: unknown) {
    this.current = soundPrefs(prefs);
    this.roster = Array.isArray(sessions) ? sessions.filter((s) => s && typeof s.id === 'string' && s.id).map(soundSession) : [];
  }
}

function attempt(what: string, work: () => void): boolean {
  try {
    work();
    return true;
  } catch (err) {
    console.error(`[vault] could not ${what}`, err);
    return false;
  }
}

// ── Values of the wrong kind (a file edited by hand, say) fall back to their defaults ──

const kindOf = (value: unknown) => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);

/** `given` laid over `defaults`, leaving out values whose kind does not match. Unknown names are kept. */
function overlay<T extends object>(defaults: T, given: unknown): T {
  const result: any = structuredClone(defaults);
  if (kindOf(given) !== 'object') return result;
  for (const [name, value] of Object.entries(given as object)) {
    if (!(name in defaults) || kindOf(value) === kindOf(result[name])) result[name] = value;
  }
  return result;
}

/** An agent, or changes to one, without the fields of the wrong kind. */
function soundAgent<T extends AgentTweak>(given: T): T {
  const model: Record<string, unknown> = { ...CUSTOM_AGENT_TEMPLATE, id: '', label: '', exe: '' };
  return Object.fromEntries(Object.entries(given).filter(([name, value]) => !(name in model) || kindOf(value) === kindOf(model[name]))) as T;
}

function soundPrefs(given: unknown): Prefs {
  const prefs = overlay(DEFAULT_PREFS, given);
  prefs.matrix = overlay(DEFAULT_PREFS.matrix, prefs.matrix);
  if (!VIEW_MODES.includes(prefs.view)) prefs.view = DEFAULT_PREFS.view;
  prefs.userAgents = prefs.userAgents.filter((a) => a && typeof a.id === 'string' && typeof a.exe === 'string').map(soundAgent);
  const tweaks = Object.entries(prefs.stockTweaks).filter(([, tweak]) => kindOf(tweak) === 'object');
  prefs.stockTweaks = Object.fromEntries(tweaks.map(([id, tweak]) => [id, soundAgent(tweak)]));
  prefs.extraProjects = prefs.extraProjects.filter((p) => typeof p === 'string');
  return prefs;
}

function soundSession(raw: any): SavedSession {
  const memo = kindOf(raw.memo) === 'object' ? Object.entries(raw.memo).filter(([, value]) => typeof value === 'string') : [];
  return {
    id: raw.id,
    agent: text(raw.agent, 'claude'),
    title: text(raw.title),
    dir: text(raw.dir),
    resumeToken: text(raw.resumeToken),
    memo: Object.fromEntries(memo) as Record<string, string>,
    born: Number(raw.born) || Date.now(),
    extraArgs: text(raw.extraArgs),
  };
}

// ── Import of the 0.1 / 0.2 state file (state.json) ─────────────────────────

const VIEW_V1: Record<string, ViewMode> = { list: 'rows', grid: 'matrix', grid2: 'matrix', gridAuto: 'fit' };
const DETECTOR_V1: Record<string, DetectorKind> = { 'claude-hooks': 'hooks', codex: 'codex', generic: 'heuristic' };

function tweakV1(raw: any): AgentTweak {
  const tweak: AgentTweak = {};
  if (typeof raw?.command === 'string') tweak.exe = raw.command;
  if (typeof raw?.args === 'string') tweak.baseArgs = raw.args;
  if (typeof raw?.waitingRegex === 'string') tweak.promptPattern = raw.waitingRegex;
  if (typeof raw?.quietMs === 'number') tweak.settleMs = raw.quietMs;
  return tweak;
}

function agentV1(raw: any): AgentSpec {
  return {
    id: text(raw.id),
    label: text(raw.name),
    tag: text(raw.badge),
    tint: text(raw.color, '#8b929e'),
    exe: text(raw.command),
    baseArgs: text(raw.args),
    detector: DETECTOR_V1[raw.adapter] ?? 'heuristic',
    promptPattern: text(raw.waitingRegex),
    settleMs: Number(raw.quietMs) || 3000,
    stock: false,
  };
}

function sessionV1(raw: any): SavedSession {
  const transcript = text(raw.meta?.transcriptPath) || text(raw.transcriptPath);
  return {
    id: text(raw.id),
    agent: text(raw.agentId, 'claude'),
    title: text(raw.name),
    dir: text(raw.cwd),
    resumeToken: text(raw.agentSessionId) || text(raw.claudeSessionId),
    memo: transcript ? { transcript } : {},
    born: Number(raw.createdAt) || Date.now(),
    extraArgs: text(raw.extraArgs),
  };
}

function convertV1(raw: any): { prefs: Partial<Prefs>; sessions: SavedSession[] } {
  const old = raw?.settings ?? {};
  const prefs: Partial<Prefs> = {};
  if (old.language === 'zh' || old.language === 'en') prefs.locale = old.language;
  if (typeof old.lastCwd === 'string') prefs.recentDir = old.lastCwd;
  if (typeof old.lastAgentId === 'string') prefs.recentAgent = old.lastAgentId;
  if (VIEW_V1[old.layout]) prefs.view = VIEW_V1[old.layout];
  if (typeof old.cardHeight === 'number') prefs.rowHeight = old.cardHeight;
  if (typeof old.pinWaiting === 'boolean') prefs.raiseBlocked = old.pinWaiting;
  if (typeof old.notify === 'boolean') prefs.alerts = old.notify;
  if (typeof old.fontSize === 'number') prefs.termFontPx = old.fontSize;
  if (typeof old.gridCols === 'number' || typeof old.gridRows === 'number') {
    prefs.matrix = { cols: Number(old.gridCols) || 2, rows: Number(old.gridRows) || 2 };
  }
  if (Array.isArray(old.customAgents)) prefs.userAgents = old.customAgents.filter((a: any) => a?.id).map(agentV1);
  if (old.agentOverrides && typeof old.agentOverrides === 'object') {
    prefs.stockTweaks = Object.fromEntries(Object.entries(old.agentOverrides).map(([id, t]) => [id, tweakV1(t)]));
  }
  if (Array.isArray(old.skillProjects)) prefs.extraProjects = old.skillProjects.filter((p: unknown) => typeof p === 'string');

  const sessions = Array.isArray(raw?.sessions) ? raw.sessions.filter((s: any) => s?.id).map(sessionV1) : [];
  return { prefs, sessions };
}
