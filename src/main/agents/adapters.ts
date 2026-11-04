import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentProfile, SessionInfo, SessionStatus } from '../../shared/types';
import { OscParser } from './osc';
import { msg } from '../../shared/i18n';

/** SessionManager 提供给适配器的能力 */
export interface AdapterHost {
  readonly info: SessionInfo;
  readonly profile: AgentProfile;
  /** 适配器自己的持久化字段（例如 claude 的 transcriptPath） */
  meta: Record<string, string>;
  setStatus(st: SessionStatus, msg?: string, force?: boolean): void;
  persist(): void;
  /** 生成 claude 用的 hooks settings 文件 */
  hookSettingsFile(): string;
}

export interface StatusAdapter {
  canResume(): boolean;
  /** agent 专属参数，拼在 profile.args 之后、用户额外参数之前 */
  launchArgs(mode: 'new' | 'resume'): string[];
  onSpawn(): void;
  onOutput(data: string): void;
  onInput(data: string): void;
  onResize(): void;
  onHook(payload: any): void;
  /** resume 启动失败：清掉旧的会话 id，下次开新会话 */
  onResumeFailed(): void;
  dispose(): void;
}

export function createAdapter(host: AdapterHost): StatusAdapter {
  switch (host.profile.adapter) {
    case 'claude-hooks':
      return new ClaudeAdapter(host);
    case 'codex':
      return new ActivityAdapter(host, true);
    default:
      return new ActivityAdapter(host, false);
  }
}

// ───────────────────────── Claude Code：http hooks ─────────────────────────

class ClaudeAdapter implements StatusAdapter {
  /** 本轮的用户指令，等待状态结束后恢复显示 */
  private prompt = '';
  constructor(private h: AdapterHost) {}

  canResume() {
    const t = this.h.meta.transcriptPath;
    return !!t && fs.existsSync(t);
  }

  launchArgs(mode: 'new' | 'resume') {
    const info = this.h.info;
    if (mode === 'new' && this.h.meta.transcriptPath) {
      // 原会话记录已不存在：换一个新的 claude 会话 id
      this.onResumeFailed();
    }
    if (!info.agentSessionId) info.agentSessionId = crypto.randomUUID();
    return [
      ...(mode === 'resume' ? ['--resume', info.agentSessionId] : ['--session-id', info.agentSessionId]),
      '--settings',
      this.h.hookSettingsFile(),
    ];
  }

  onResumeFailed() {
    this.h.meta.transcriptPath = '';
    this.h.info.agentSessionId = crypto.randomUUID();
    this.h.persist();
  }

  onSpawn() {}
  onOutput() {}
  onInput() {}
  onResize() {}
  dispose() {}

  onHook(p: any) {
    const h = this.h;
    const ev: string = p?.hook_event_name ?? '';

    // 记录 Claude 的会话 id / transcript（/clear 之后会变化），用于下次 --resume
    let changed = false;
    if (typeof p.session_id === 'string' && p.session_id && p.session_id !== h.info.agentSessionId) {
      h.info.agentSessionId = p.session_id;
      changed = true;
    }
    if (typeof p.transcript_path === 'string' && p.transcript_path && p.transcript_path !== h.meta.transcriptPath) {
      h.meta.transcriptPath = p.transcript_path;
      changed = true;
    }
    if (changed) h.persist();

    const st = h.info.status;
    switch (ev) {
      case 'SessionStart':
        if (st !== 'running' && st !== 'waiting') h.setStatus('idle');
        break;
      case 'UserPromptSubmit': {
        const prompt = String(p.prompt ?? '').replace(/\s+/g, ' ').trim();
        this.prompt = prompt ? `▶ ${prompt.slice(0, 120)}` : '';
        h.setStatus('running', this.prompt, true);
        break;
      }
      case 'PreToolUse':
        if (p.tool_name === 'AskUserQuestion') h.setStatus('waiting', msg('msg.asking'), true);
        else if (st !== 'waiting') h.setStatus('running');
        break;
      case 'PostToolUse':
        h.setStatus('running', st === 'waiting' ? this.prompt : undefined);
        break;
      case 'PermissionRequest':
        h.setStatus('waiting', p.tool_name === 'AskUserQuestion' ? msg('msg.asking') : msg('msg.permission', { tool: p.tool_name ?? 'tool' }), true);
        break;
      case 'Notification': {
        const nt: string = p.notification_type ?? '';
        const msg: string = String(p.message ?? '');
        if (nt === 'idle_prompt' || /waiting for your input/i.test(msg)) {
          // 空闲提醒：被 Esc 打断时没有 Stop 事件，靠它把 🔴 改回 🟢
          if (st === 'running') h.setStatus('done');
        } else if (nt === 'permission_prompt' || nt === 'elicitation_dialog' || /permission|needs your/i.test(msg)) {
          // PermissionRequest 已经给出更具体的消息时不覆盖
          h.setStatus('waiting', st !== 'waiting' && msg ? msg : undefined, true);
        }
        break;
      }
      case 'Stop':
        h.setStatus('done', st === 'waiting' ? this.prompt : undefined);
        break;
    }
  }
}

// ───────────────────── Codex / 通用：输出活动 + 终端通知 ─────────────────────

const ECHO_WINDOW = 250; // 按键后这么短时间内的输出视为回显
const RESIZE_WINDOW = 700; // 调整尺寸引起的重绘
const STARTUP_WINDOW = 1500;

class ActivityAdapter implements StatusAdapter {
  private osc = new OscParser();
  private waitingRe: RegExp | null;
  private armed = false; // 用户提交过至少一次输入之后才开始判断 🔴
  private spawnedAt = 0;
  private lastInputAt = 0;
  private lastResizeAt = 0;
  private lastActivityAt = 0;
  private suppressUntil = 0;
  private tail = '';
  private timer: NodeJS.Timeout;

  constructor(
    private h: AdapterHost,
    private isCodex: boolean,
  ) {
    let re: RegExp | null = null;
    try {
      re = h.profile.waitingRegex ? new RegExp(h.profile.waitingRegex, 'i') : null;
    } catch {
      re = null;
    }
    this.waitingRe = re;
    this.timer = setInterval(() => this.tick(), 400);
  }

  canResume() {
    return this.isCodex && !!this.h.info.agentSessionId;
  }

  launchArgs(mode: 'new' | 'resume') {
    if (this.isCodex && mode === 'resume' && this.h.info.agentSessionId) return ['resume', this.h.info.agentSessionId];
    return [];
  }

  onResumeFailed() {
    this.h.info.agentSessionId = '';
    this.h.persist();
  }

  onSpawn() {
    this.armed = false;
    this.spawnedAt = Date.now();
    this.tail = '';
  }

  onResize() {
    this.lastResizeAt = Date.now();
  }

  onHook() {}

  onInput(data: string) {
    const now = Date.now();
    this.lastInputAt = now;
    if (/[\r\n]/.test(data)) {
      this.armed = true;
      // 在等待状态下按回车（批准 / 回答）→ 继续运行
      if (this.h.info.status === 'waiting') {
        this.lastActivityAt = now;
        this.h.setStatus('running', '');
      }
    }
  }

  onOutput(data: string) {
    const now = Date.now();
    const { signals, text } = this.osc.feed(data);

    for (const s of signals) {
      if (s.kind === 'notify') this.onNotify(s.text);
      else if (s.kind === 'bell' && !this.isCodex && this.armed) this.h.setStatus('waiting', msg('msg.bell'), true);
    }

    if (text) this.tail = (this.tail + text).slice(-4000);

    const isNoise =
      now - this.lastInputAt < ECHO_WINDOW ||
      now - this.lastResizeAt < RESIZE_WINDOW ||
      now - this.spawnedAt < STARTUP_WINDOW ||
      now < this.suppressUntil;
    if (isNoise || !this.armed || !data.length) return;

    this.lastActivityAt = now;
    const st = this.h.info.status;
    if (st !== 'running' && st !== 'waiting') this.h.setStatus('running', '');
  }

  private onNotify(text: string) {
    const msg = text.trim().slice(0, 200);
    this.armed = true;
    this.suppressUntil = Date.now() + 1500; // 通知之后的收尾重绘不要再判成 🔴
    if (this.waitingRe?.test(msg)) this.h.setStatus('waiting', msg, true);
    else {
      this.h.setStatus('done', msg || undefined);
      if (this.isCodex) this.findCodexSession();
    }
  }

  private tick() {
    if (this.h.info.status !== 'running') return;
    if (Date.now() - this.lastActivityAt < this.h.profile.quietMs) return;
    // 安静下来了：看屏幕最后一段是不是在问问题
    const lastLines = this.tail.slice(-800);
    const m = this.waitingRe ? lastLines.match(this.waitingRe) : null;
    if (m) {
      // 取最后一条匹配的行（通常就是正在等待回答的那句提示）
      const line =
        lastLines
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && this.waitingRe!.test(l))
          .pop() || m[0];
      this.h.setStatus('waiting', line.slice(0, 160));
    } else {
      this.h.setStatus('done');
    }
    if (this.isCodex) this.findCodexSession();
  }

  /** 在 ~/.codex/sessions 里找到本次会话的 rollout 文件，记下会话 id 以便 `codex resume <id>` */
  private findCodexSession() {
    if (this.h.info.agentSessionId) return;
    try {
      const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
      const root = path.join(home, 'sessions');
      const days = [0, 1].map((d) => {
        const t = new Date(Date.now() - d * 86400_000);
        return path.join(root, String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0'));
      });
      const want = path.resolve(this.h.info.cwd).toLowerCase();
      let best: { id: string; mtime: number } | null = null;
      for (const dir of days) {
        if (!fs.existsSync(dir)) continue;
        for (const f of fs.readdirSync(dir)) {
          if (!f.endsWith('.jsonl')) continue;
          const full = path.join(dir, f);
          const stat = fs.statSync(full);
          if (stat.mtimeMs < this.spawnedAt - 5000) continue;
          const first = readFirstLine(full);
          let meta: any;
          try {
            meta = JSON.parse(first);
          } catch {
            continue;
          }
          const payload = meta?.payload ?? meta;
          const cwd = typeof payload?.cwd === 'string' ? path.resolve(payload.cwd).toLowerCase() : '';
          const id = payload?.id ?? /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(f)?.[1];
          if (cwd === want && id && (!best || stat.mtimeMs > best.mtime)) best = { id, mtime: stat.mtimeMs };
        }
      }
      if (best) {
        this.h.info.agentSessionId = best.id;
        this.h.persist();
      }
    } catch {
      /* 找不到就算了，重启时开新会话 */
    }
  }

  dispose() {
    clearInterval(this.timer);
  }
}

function readFirstLine(file: string): string {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(16384);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const s = buf.subarray(0, n).toString('utf8');
    const i = s.indexOf('\n');
    return i >= 0 ? s.slice(0, i) : s;
  } finally {
    fs.closeSync(fd);
  }
}
