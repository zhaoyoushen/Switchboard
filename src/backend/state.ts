import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { mergeTweaks } from './agents/catalog';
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

/**
 * A start on which something saved earlier could not be used, or was found again, and what was done about it; or a
 * state file that could not be written later on. All names are full paths.
 */
export interface StateTrouble {
  file: string;
  /**
   * unusable: damaged or from a newer version · unreadable: cannot be read at all · missing: gone, though a copy is
   * there · none: the file is sound, this is only about earlier copies · unwritable: sound, but changes do not get into it
   * · partly: some of its sessions are damaged, the rest is in use
   */
  why: 'unusable' | 'unreadable' | 'missing' | 'none' | 'unwritable' | 'partly';
  /** Where an unusable or partly damaged file was kept; null when there is no such copy. */
  keptAs: string | null;
  /** The earlier file the sessions and settings were taken from; null when there was none. */
  source: string | null;
  /** Earlier copies that were needed and cannot be read: where each of them is now. Their sessions are not in the list. */
  unread: string[];
  /** Earlier copies that were needed and can be opened, but are damaged or from a newer version: where each of them is now. */
  unusable: string[];
  /** Copies that could not be read for a while and can be now: their sessions are back. The files are still there. */
  recovered: string[];
  /** Earlier copies that are in use, except for some damaged sessions: where each of them is now. */
  partial?: string[];
  /** off: nothing is written in this run, to protect the file · failing: writing was tried and did not work */
  saving: 'on' | 'off' | 'failing';
}

const SCHEMA = 2;
const FILE_NAME = 'switchboard.json';
const WRITE_DELAY_MS = 250;
/** How soon writing is tried again after it failed. */
const RETRY_MS = 15_000;
/** When writing came back twice in this time and fails once more, the user is told only if the next try fails as well. */
const CALM_MS = 60_000;
/** In the names of copies: still to be read · sessions added to the list · content of no use. */
const WAITING = '.bak-waiting-';
const RESTORED = '.bak-restored-';
const UNUSABLE = '.bak-unusable-';

interface Disk {
  schema: number;
  prefs: Prefs;
  sessions: SavedSession[];
  /**
   * Names of copies that are dealt with: waiting ones whose sessions were added, though they could not be renamed
   * yet, and ones of no use that the user has been told of. Saved together with the sessions, so that each copy is
   * added once only. Versions that do not know this field leave it out, like the next one.
   */
  settledCopies?: string[];
  /** When the copy was set aside that the language was taken from: an older one does not change it again. */
  localeFrom?: number;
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
 * and from one that cannot be read, which says nothing about its content. Without a list of sessions, be it an empty
 * one, or with nothing but damaged ones in it, the content is damaged: we always write one. `partial` tells that some
 * of them are. A virus scanner or a sync program may hold a file for a moment, so reading is tried a few times.
 */
function readDisk(file: string): { disk: Partial<Disk>; partial: boolean } | { disk?: undefined; partial?: undefined; why: 'missing' | 'unusable' | 'unreadable' } {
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
    if (disk?.schema === SCHEMA && Array.isArray(disk.sessions)) {
      const sound = disk.sessions.filter(isSession).length;
      if (sound || !disk.sessions.length) return { disk, partial: sound < disk.sessions.length };
    }
  } catch {
    // damaged
  }
  return { why: 'unusable' };
}

/** When a copy was set aside, from its name. */
const stampOf = (copy: string) => Number(copy.slice(copy.lastIndexOf('-') + 1)) || 0;

const isSession = (raw: any) => !!raw && typeof raw.id === 'string' && raw.id !== '';

const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback);

/**
 * Preferences and the session list, kept in one JSON file inside the user-data folder.
 * Changes are written a moment later, in one go, through a temp file.
 *
 * A file that cannot be used (damaged, or written by a newer version) is copied to another name before
 * anything is written, and the copy made at the last good start takes its place. When it cannot be copied, or
 * cannot even be read, nothing is written at all: the file may hold more than we know.
 * The copy of the last good start is replaced only by a state that was read successfully, and once more when sessions
 * of an earlier copy were added to that and saved.
 *
 * When that copy is needed but of no use, it is renamed before anything is written, so that later starts do not
 * replace it, and the user is told where it is until told() says that they were. When it could not even be read, every start tries it again, and adds its sessions once that works.
 * A copy that cannot be renamed is left alone, and nothing is written.
 *
 * Of a file or copy with some damaged sessions the others are used, and it is kept in the same ways.
 */
export class Vault {
  private current: Prefs = structuredClone(DEFAULT_PREFS);
  private roster: SavedSession[] = [];
  private timer: NodeJS.Timeout | null = null;
  private sealed = false;
  private settledCopies: string[] = [];
  private localeFrom = 0;
  /** Sessions were added from an earlier copy, and the copy of the last good start does not have them yet. */
  private backupDue = false;
  private readonly file: string;
  /** Set when the state file was of no use, or gone: the user should be told. */
  readonly trouble: StateTrouble | null = null;
  /** The latest attempt to write failed. The user is told once, and again only after it has worked in between. */
  private failing = false;
  private failureTold = false;
  /** When writing worked again after it had failed: the time before last, and the last one. */
  private workedAgain = [-Infinity, -Infinity];
  private onFailing: ((trouble: StateTrouble) => void) | null = null;
  private onWorking: (() => void) | null = null;

  /** @param olderFiles state files of earlier versions, tried in order when no current file exists */
  constructor(folder: string, olderFiles: string[] = []) {
    attempt('make the data folder', () => fs.mkdirSync(folder, { recursive: true }));
    this.file = path.join(folder, FILE_NAME);

    const backup = `${this.file}.bak`;
    const found = readDisk(this.file);
    const earlier = found.disk ? found : readDisk(backup);
    if (earlier.disk) this.adopt(earlier.disk.prefs, earlier.disk.sessions);
    const { settledCopies, localeFrom } = earlier.disk ?? {};
    if (typeof localeFrom === 'number') this.localeFrom = localeFrom;
    if (Array.isArray(settledCopies)) {
      const gone = (name: string) => name.startsWith(FILE_NAME + UNUSABLE) && !fs.existsSync(path.join(folder, name));
      this.settledCopies = settledCopies.filter((name) => typeof name === 'string' && !gone(name));
    }
    if (found.disk && !found.partial) this.backUp();

    const unread: string[] = [];
    const unusable: string[] = [];
    const recovered: string[] = [];
    const partial: string[] = [];
    /** All whose sessions are added in this start. */
    const added: string[] = [];
    const settled: [copy: string, kind: string][] = [];
    const before = this.settledCopies.length;
    /** A copy that is needed is still where the next start would replace it. */
    let exposed = false;
    let inUse = backup;
    if (!found.disk && earlier.partial) {
      // its sessions are in the list already; the loop below does the rest
      const moved = found.why === 'unreadable' ? null : this.moveAside(backup, WAITING, Date.now());
      if (moved) this.settledCopies.push(path.basename((inUse = moved)));
      else partial.push(backup);
      exposed = !moved;
    }
    for (const copy of this.copies(WAITING)) {
      const read = readDisk(copy);
      const done = this.settledCopies.includes(path.basename(copy));
      if (!read.disk && read.why !== 'unusable') {
        if (!done && read.why === 'unreadable') unread.push(copy);
        continue;
      }
      settled.push([copy, read.disk && !read.partial ? RESTORED : UNUSABLE]);
      if (read.partial) partial.push(copy);
      if (done) continue; // only the new name is missing
      if (!read.partial) (read.disk ? recovered : unusable).push(copy);
      if (!read.disk) continue; // settled once the user knows
      added.push(copy);
      this.merge(read.disk, stampOf(copy));
      this.backupDue = true;
      this.settledCopies.push(path.basename(copy));
    }

    let keptAs: string | null = null;
    if (found.partial) {
      keptAs = this.keepAside();
      this.sealed = !keptAs;
    }
    if (!found.disk) {
      if (!earlier.disk && earlier.why !== 'missing') {
        const closed = earlier.why === 'unreadable';
        // an unreadable state file keeps this run from writing, so that the copy is safe where it is
        const moved = found.why === 'unreadable' ? null : this.moveAside(backup, closed ? WAITING : UNUSABLE, Date.now());
        exposed = !moved;
        (closed ? unread : unusable).push(moved ?? backup);
      }
      if (found.why === 'unusable' && !exposed) keptAs = this.keepAside();
      this.sealed = exposed || (found.why !== 'missing' && !keptAs);
    }

    // Renamed by a run that ended before the user was told. Not when the list of those they know of cannot be read.
    if (found.disk || (found.why !== 'unreadable' && (earlier.disk || earlier.why !== 'unreadable'))) {
      for (const copy of this.copies(UNUSABLE)) {
        if (!unusable.includes(copy) && !this.settledCopies.includes(path.basename(copy))) (readDisk(copy).partial ? partial : unusable).push(copy);
      }
    }

    let source = found.disk ? null : earlier.disk ? inUse : (added[0] ?? null);
    for (const candidate of found.disk || source || unread.length ? [] : olderFiles) {
      const old = readJson(candidate);
      if (!old) continue;
      const converted = convertV1(old);
      this.adopt(converted.prefs, converted.sessions);
      source = candidate;
      break;
    }

    const why = found.partial ? 'partly' : found.disk ? 'none' : found.why;
    const told = (!found.disk && (found.why !== 'missing' || !!earlier.disk)) || found.partial || unread.length + unusable.length + recovered.length + partial.length > 0;
    // at once: the next start must find this, not the unusable file again
    const saved = !((told && !found.disk) || found.partial || source || this.settledCopies.length > before) || this.save();
    for (const [copy, kind] of saved && !this.sealed ? settled : []) {
      const moved = this.moveAside(copy, kind, stampOf(copy) || Date.now());
      if (!moved) continue;
      const known = this.settledCopies.includes(path.basename(copy));
      this.settledCopies = this.settledCopies.filter((name) => name !== path.basename(copy));
      if (known && kind === UNUSABLE && !partial.includes(copy)) this.settledCopies.push(path.basename(moved));
      for (const list of [recovered, unusable, partial]) if (list.includes(copy)) list[list.indexOf(copy)] = moved;
      if (source === copy) source = moved;
    }
    const saving = this.sealed ? 'off' : saved ? 'on' : 'failing';
    if (told) this.trouble = { file: this.file, why, keptAs, source, unread, unusable, recovered, ...(partial.length ? { partial } : {}), saving };
  }

  /** The user has seen `trouble`: the copies that are damaged need not be mentioned again. */
  told() {
    const news = [...(this.trouble?.unusable ?? []), ...(this.trouble?.partial ?? [])].map((copy) => path.basename(copy)).filter((name) => !this.settledCopies.includes(name));
    if (!news.length) return;
    this.settledCopies.push(...news);
    this.touch();
  }

  /**
   * `onFailing` is called when changes stop getting into the file, `onWorking` when they do again. What `trouble`
   * says already is not repeated.
   */
  watchSaving(onFailing: (trouble: StateTrouble) => void, onWorking?: () => void) {
    this.onFailing = onFailing;
    this.onWorking = onWorking ?? null;
    const known = this.trouble?.saving === 'failing';
    if (this.failing && !known) this.tellFailing();
    if (!this.failing && known) this.onWorking?.();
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
    if (this.timer) clearTimeout(this.timer);
  }

  /** Write immediately. */
  writeNow() {
    if (this.sealed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const disk: Disk = { schema: SCHEMA, prefs: this.current, sessions: this.roster };
    if (this.settledCopies.length) disk.settledCopies = this.settledCopies;
    if (this.localeFrom) disk.localeFrom = this.localeFrom;
    const scratch = `${this.file}.part`;
    // flush: otherwise a power cut can leave the new name pointing at an empty file
    fs.writeFileSync(scratch, JSON.stringify(disk, null, 2), { flush: true });
    fs.renameSync(scratch, this.file);
    if (this.backupDue) this.backupDue = !this.backUp();
  }

  /** Make the state file the copy of the last good start. */
  private backUp(): boolean {
    const backup = `${this.file}.bak`;
    return attempt('back up the state', () => {
      // in two steps: on a full disk, copying would leave half a file where a good one was
      fs.copyFileSync(this.file, `${backup}.part`);
      fs.renameSync(`${backup}.part`, backup);
    });
  }

  private touch(delay = WRITE_DELAY_MS) {
    if (this.sealed) return;
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.save();
    }, delay);
  }

  /** Write, and keep trying when that fails. */
  private save(): boolean {
    const worked = attempt('save', () => this.writeNow());
    const before = this.failing;
    this.failing = !worked;
    if (worked) {
      this.failureTold = false;
      if (!before) return true;
      this.workedAgain = [this.workedAgain[1], Date.now()];
      this.onWorking?.();
      return true;
    }
    this.touch(RETRY_MS);
    if (!this.failureTold && (before || Date.now() - this.workedAgain[0] >= CALM_MS)) this.tellFailing();
    return false;
  }

  private tellFailing() {
    this.failureTold = true;
    this.onFailing?.({ file: this.file, why: 'unwritable', keptAs: null, source: null, unread: [], unusable: [], recovered: [], saving: 'failing' });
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

  /** The copies of one kind, the latest first. */
  private copies(kind: string): string[] {
    const folder = path.dirname(this.file);
    let names: string[] = [];
    attempt('look for earlier copies', () => (names = fs.readdirSync(folder)));
    return names
      .filter((name) => name.startsWith(FILE_NAME + kind))
      .sort()
      .reverse()
      .map((name) => path.join(folder, name));
  }

  /** Renaming works without reading, unlike copying. The new name, or null when that failed too. */
  private moveAside(copy: string, kind: string, stamp: number): string | null {
    const name = () => `${this.file}${kind}${stamp}`;
    while (fs.existsSync(name()) || this.settledCopies.includes(path.basename(name()))) stamp++;
    return attempt('rename an earlier copy', () => fs.renameSync(copy, name())) ? name() : null;
  }

  /** Add what an earlier copy, set aside at `stamp`, has. Where both have a say, what is here now was chosen later and stays. */
  private merge(copy: Partial<Disk>, stamp: number) {
    const { current: now, roster } = this;
    this.adopt(copy.prefs, copy.sessions);
    const old = this.current;
    const takeLocale = old.locale && stamp > this.localeFrom;
    if (takeLocale) this.localeFrom = stamp;
    const known = new Set(roster.map((s) => s.id));
    this.roster = [...this.roster.filter((s) => !known.has(s.id)), ...roster];
    const changes = <T extends object>(values: T, defaults: T) =>
      Object.fromEntries(Object.entries(values).filter(([name, value]) => !isDeepStrictEqual(value, defaults[name as keyof T])));
    this.current = {
      ...old,
      ...changes(now, DEFAULT_PREFS),
      matrix: { ...old.matrix, ...changes(now.matrix, DEFAULT_PREFS.matrix) },
      // until a copy has been added it may be the system's, filled in for lack of one: not a choice
      locale: takeLocale ? old.locale : now.locale || old.locale,
      userAgents: [...old.userAgents.filter((a) => !now.userAgents.some((b) => b.id === a.id)), ...now.userAgents],
      stockTweaks: mergeTweaks(old.stockTweaks, now.stockTweaks),
      extraProjects: [...new Set([...old.extraProjects, ...now.extraProjects])],
      sessionOrder: [...new Set([...old.sessionOrder, ...now.sessionOrder])],
    };
  }

  private adopt(prefs: unknown, sessions: unknown) {
    this.current = soundPrefs(prefs);
    this.roster = Array.isArray(sessions) ? sessions.filter(isSession).map(soundSession) : [];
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
