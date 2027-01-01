import fs from 'node:fs';
import path from 'node:path';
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

const SCHEMA = 2;
const FILE_NAME = 'switchboard.json';
const WRITE_DELAY_MS = 250;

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
 * A file that cannot be used (damaged, or written by a newer version) is kept under another name before
 * anything is written, and the copy made at the last good start takes its place. When it cannot be kept, or
 * cannot even be read, nothing is written at all: the file may hold more than we know.
 */
export class Vault {
  private current: Prefs = structuredClone(DEFAULT_PREFS);
  private roster: SavedSession[] = [];
  private timer: NodeJS.Timeout | null = null;
  private sealed = false;
  private readonly file: string;
  /** What the user should know about this start: an earlier state was brought back, or nothing will be saved. */
  readonly trouble: 'restored' | 'unsaved' | null = null;

  /** @param olderFiles state files of earlier versions, tried in order when no current file exists */
  constructor(folder: string, olderFiles: string[] = []) {
    fs.mkdirSync(folder, { recursive: true });
    this.file = path.join(folder, FILE_NAME);

    const backup = `${this.file}.bak`;
    const found = readDisk(this.file);
    if (found.disk) {
      this.adopt(found.disk.prefs, found.disk.sessions);
      attempt('back up the state', () => fs.copyFileSync(this.file, backup));
      return;
    }
    if (found.why !== 'missing') {
      const kept = found.why === 'unusable' && this.keepAside();
      this.sealed = !kept;
      this.trouble = kept ? 'restored' : 'unsaved';
      const earlier = readDisk(backup).disk;
      if (earlier) {
        this.adopt(earlier.prefs, earlier.sessions);
        olderFiles = [];
      }
    }
    for (const candidate of olderFiles) {
      const old = readJson(candidate);
      if (!old) continue;
      const converted = convertV1(old);
      this.adopt(converted.prefs, converted.sessions);
      this.writeNow();
      break;
    }
    // at once: the next start must find this, not the unusable file again
    if (this.trouble) attempt('save', () => this.writeNow());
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

  /** Copy rather than rename, so that there is a state file at every moment. */
  private keepAside(): boolean {
    const aside = `${this.file}.unreadable-${Date.now()}`;
    console.error(`[vault] ${FILE_NAME} cannot be used; keeping it as ${path.basename(aside)}`);
    return (
      attempt('copy the unusable state', () => fs.copyFileSync(this.file, aside)) ||
      attempt('rename the unusable state', () => fs.renameSync(this.file, aside))
    );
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
