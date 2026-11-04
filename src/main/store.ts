import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, AppSettings } from '../shared/types';

/** 需要跨重启保存的会话字段 */
export interface PersistedSession {
  id: string;
  agentId: string;
  name: string;
  cwd: string;
  agentSessionId: string;
  /** 适配器自己的字段，例如 claude 的 transcriptPath */
  meta: Record<string, string>;
  createdAt: number;
  extraArgs: string;
}

interface StateFile {
  settings: AppSettings;
  sessions: PersistedSession[];
}

/** 兼容 v0.1 的存档格式（只有 claude） */
function migrate(s: any): PersistedSession {
  return {
    id: s.id,
    agentId: s.agentId ?? 'claude',
    name: s.name,
    cwd: s.cwd,
    agentSessionId: s.agentSessionId ?? s.claudeSessionId ?? '',
    meta: s.meta ?? (s.transcriptPath ? { transcriptPath: s.transcriptPath } : {}),
    createdAt: s.createdAt ?? Date.now(),
    extraArgs: s.extraArgs ?? '',
  };
}

export class Store {
  private file: string;
  private state: StateFile;
  private timer?: NodeJS.Timeout;

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'state.json');
    this.state = { settings: { ...DEFAULT_SETTINGS }, sessions: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.state.settings = { ...DEFAULT_SETTINGS, ...(raw.settings ?? {}) };
      // 旧版本的固定 2×2 布局 → 自定义网格 2×2
      if ((this.state.settings.layout as string) === 'grid2') this.state.settings.layout = 'grid';
      this.state.sessions = Array.isArray(raw.sessions) ? raw.sessions.map(migrate) : [];
    } catch {
      /* 首次运行 */
    }
  }

  get settings() {
    return this.state.settings;
  }
  get sessions() {
    return this.state.sessions;
  }

  updateSettings(patch: Partial<AppSettings>) {
    this.state.settings = { ...this.state.settings, ...patch };
    this.save();
    return this.state.settings;
  }

  upsertSession(s: PersistedSession) {
    const i = this.state.sessions.findIndex((x) => x.id === s.id);
    if (i >= 0) this.state.sessions[i] = s;
    else this.state.sessions.push(s);
    this.save();
  }

  removeSession(id: string) {
    this.state.sessions = this.state.sessions.filter((x) => x.id !== id);
    this.save();
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    clearTimeout(this.timer);
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.file);
  }
}
