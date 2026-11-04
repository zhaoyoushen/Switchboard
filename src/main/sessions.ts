import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as pty from 'node-pty';
import type { AgentProfile, SessionInfo, SessionStatus } from '../shared/types';
import type { PersistedSession, Store } from './store';
import type { HookServer } from './hookServer';
import { AdapterHost, createAdapter, StatusAdapter } from './agents/adapters';
import { getProfile, resolveCommand } from './agents/registry';
import { I18nKey, msg, t, tr } from '../shared/i18n';

const BUFFER_LIMIT = 1_000_000; // 每个会话保留的输出（字符），用于界面重载后回放
const RESUME_FAIL_WINDOW = 8000; // resume 后这么短时间内异常退出 → 视为恢复失败

interface Session extends AdapterHost {
  info: SessionInfo;
  profile: AgentProfile;
  meta: Record<string, string>;
  adapter: StatusAdapter;
  proc?: pty.IPty;
  chunks: string[];
  size: number;
  cols: number;
  rows: number;
  spawnedAt: number;
  mode: 'new' | 'resume';
}

/** 解析参数字符串，支持 "带空格的值" */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s ?? ''))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** cmd.exe 的参数引用 */
function cmdQuote(a: string) {
  return /[\s"&|<>^()%!]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a;
}

/** 启动 claude 等子进程前要清掉的环境变量（避免被识别成"嵌套子会话"，以及 Electron 自身变量泄漏） */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  for (const k of Object.keys(env)) {
    if (
      k === 'CLAUDECODE' ||
      k === 'CLAUDE_PID' ||
      k === 'CLAUDE_EFFORT' ||
      /^CLAUDE_CODE_(CHILD_SESSION|SESSION_ID|SESSION_ATTENDED|ENTRYPOINT|EXECPATH|SSE_PORT|MESSAGING_.*)$/.test(k) ||
      k.startsWith('ELECTRON_')
    )
      delete env[k];
  }
  env.COLORTERM = 'truecolor';
  return env;
}

/**
 * 管理所有 agent 进程：启动、输入输出；状态判断交给各自的适配器。
 * 事件：data(id, chunk) / update(info) / removed(id) / status(info, prev)
 */
export class SessionManager extends EventEmitter {
  private sessions = new Map<string, Session>();

  constructor(
    private store: Store,
    private hooks: HookServer,
    private hooksDir: string,
  ) {
    super();
  }

  list(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => ({ ...s.info }));
  }

  getBuffer(id: string): string {
    return this.sessions.get(id)?.chunks.join('') ?? '';
  }

  /** 启动时恢复上次的会话 */
  restoreAll() {
    for (const p of this.store.sessions) {
      const s = this.makeSession(p);
      this.sessions.set(p.id, s);
      this.emit('update', { ...s.info });
      this.spawn(s, s.adapter.canResume() ? 'resume' : 'new');
    }
  }

  create(agentId: string, name: string, cwd: string, extraArgs: string): SessionInfo {
    const p: PersistedSession = {
      id: crypto.randomUUID(),
      agentId,
      name,
      cwd,
      agentSessionId: '',
      meta: {},
      createdAt: Date.now(),
      extraArgs,
    };
    const s = this.makeSession(p);
    this.sessions.set(p.id, s);
    s.persist();
    this.emit('update', { ...s.info });
    this.spawn(s, 'new');
    return { ...s.info };
  }

  write(id: string, data: string) {
    const s = this.sessions.get(id);
    if (!s?.proc) return;
    s.adapter.onInput(data);
    s.proc.write(data);
  }

  resize(id: string, cols: number, rows: number) {
    const s = this.sessions.get(id);
    if (!s || cols < 2 || rows < 2) return;
    if (s.cols === cols && s.rows === rows) return;
    s.cols = cols;
    s.rows = rows;
    s.adapter.onResize();
    try {
      s.proc?.resize(cols, rows);
    } catch {
      /* 进程已退出 */
    }
  }

  close(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    const proc = s.proc;
    s.proc = undefined;
    this.kill(proc);
    s.adapter.dispose();
    this.sessions.delete(id);
    this.store.removeSession(id);
    fs.rmSync(path.join(this.hooksDir, `${id}.json`), { force: true });
    this.emit('removed', id);
  }

  restart(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    const proc = s.proc;
    s.proc = undefined;
    this.kill(proc);
    // 重新读取 agent 配置（可能刚在设置里改过参数）
    s.adapter.dispose();
    s.profile = this.profileFor(s.info.agentId);
    s.adapter = createAdapter(s);
    this.appendOutput(s, `\r\n\x1b[90m${this.L('term.restart')}\x1b[0m\r\n`);
    this.spawn(s, s.adapter.canResume() ? 'resume' : 'new');
  }

  markIdle(id: string) {
    const s = this.sessions.get(id);
    if (s && s.info.status !== 'exited') s.setStatus('idle', '');
  }

  killAll() {
    for (const s of this.sessions.values()) {
      const proc = s.proc;
      s.proc = undefined;
      this.kill(proc);
      s.adapter.dispose();
    }
  }

  /** Claude Code hook 回调 */
  handleHook(id: string, payload: any) {
    this.sessions.get(id)?.adapter.onHook(payload);
  }

  // ───────────────────────── 内部 ─────────────────────────

  private profileFor(agentId: string): AgentProfile {
    return (
      getProfile(this.store.settings, agentId) ?? {
        id: agentId,
        name: this.L('agent.unknown', { id: agentId }),
        badge: '?',
        color: '#8b929e',
        command: agentId,
        args: '',
        adapter: 'generic',
        waitingRegex: '',
        quietMs: 3000,
        builtin: false,
      }
    );
  }

  private makeSession(p: PersistedSession): Session {
    const mgr = this;
    const s = {
      info: {
        id: p.id,
        agentId: p.agentId,
        name: p.name,
        cwd: p.cwd,
        status: 'idle',
        statusSince: Date.now(),
        lastMessage: '',
        agentSessionId: p.agentSessionId,
        createdAt: p.createdAt,
        extraArgs: p.extraArgs ?? '',
      },
      profile: this.profileFor(p.agentId),
      meta: { ...(p.meta ?? {}) },
      chunks: [],
      size: 0,
      cols: 120,
      rows: 30,
      spawnedAt: 0,
      mode: 'new',
      setStatus(st: SessionStatus, msg?: string, force = false) {
        mgr.setStatus(s, st, msg, force);
      },
      persist() {
        mgr.store.upsertSession({
          id: s.info.id,
          agentId: s.info.agentId,
          name: s.info.name,
          cwd: s.info.cwd,
          agentSessionId: s.info.agentSessionId,
          meta: s.meta,
          createdAt: s.info.createdAt,
          extraArgs: s.info.extraArgs,
        });
      },
      hookSettingsFile() {
        return mgr.hooks.writeSessionSettings(mgr.hooksDir, s.info.id);
      },
    } as unknown as Session;
    s.adapter = createAdapter(s);
    return s;
  }

  private setStatus(s: Session, status: SessionStatus, msg: string | undefined, force: boolean) {
    const prev = s.info.status;
    const msgChanged = msg !== undefined && msg !== s.info.lastMessage;
    if (prev === status && !force && !msgChanged) return;
    if (msg !== undefined) s.info.lastMessage = msg;
    if (prev !== status) s.info.statusSince = Date.now();
    s.info.status = status;
    this.emit('update', { ...s.info });
    if (prev !== status) this.emit('status', { ...s.info }, prev);
  }

  private appendOutput(s: Session, data: string) {
    s.chunks.push(data);
    s.size += data.length;
    while (s.size > BUFFER_LIMIT && s.chunks.length > 1) s.size -= s.chunks.shift()!.length;
    this.emit('data', s.info.id, data);
  }

  private kill(proc?: pty.IPty) {
    if (!proc) return;
    try {
      proc.kill();
    } catch {
      /* ignore */
    }
  }

  /** 当前界面语言的翻译 */
  private L(key: I18nKey, params?: Record<string, string | number>) {
    return t(this.store.settings.language || 'zh', key, params);
  }

  /** 启动失败：终端里打印当前语言的提示，卡片上存与语言无关的消息引用 */
  private fail(s: Session, key: I18nKey, params?: Record<string, string | number>, extra = '') {
    this.appendOutput(s, `\x1b[31m${this.L(key, params)}${extra}\x1b[0m\r\n`);
    s.info.exitCode = -1;
    s.setStatus('exited', msg(key, params), true);
  }

  private spawn(s: Session, mode: 'new' | 'resume') {
    if (!fs.existsSync(s.info.cwd)) return this.fail(s, 'err.cwdMissing', { dir: s.info.cwd });

    const exe = resolveCommand(s.profile.command);
    if (!exe) {
      const lang = this.store.settings.language || 'zh';
      const hint = s.profile.installHint ? `\r\n${this.L('err.install', { hint: tr(lang, s.profile.installHint) })}` : '';
      return this.fail(s, 'err.notInstalled', { cmd: s.profile.command, name: s.profile.name }, hint);
    }

    const args = [...splitArgs(s.profile.args), ...s.adapter.launchArgs(mode), ...splitArgs(s.info.extraArgs)];
    const env = cleanEnv();
    env.SWB_SESSION_ID = s.info.id;

    // .cmd/.bat（例如 npm 安装的 codex）需要通过 cmd.exe 启动，命令行原样传入
    let file = exe;
    let ptyArgs: string[] | string = args;
    if (/\.(cmd|bat)$/i.test(exe)) {
      file = process.env.ComSpec || 'cmd.exe';
      ptyArgs = `/d /s /c "${[exe, ...args].map(cmdQuote).join(' ')}"`;
    }

    let proc: pty.IPty;
    try {
      proc = pty.spawn(file, ptyArgs, {
        name: 'xterm-256color',
        cols: s.cols,
        rows: s.rows,
        cwd: s.info.cwd,
        env,
        useConpty: true,
      });
    } catch (e: any) {
      return this.fail(s, 'err.spawn', { name: s.profile.name, exe, msg: e.message });
    }

    s.proc = proc;
    s.mode = mode;
    s.spawnedAt = Date.now();
    s.info.exitCode = undefined;
    s.adapter.onSpawn();
    s.setStatus('idle', mode === 'resume' ? msg('msg.resumed') : '', true);

    proc.onData((d) => {
      if (s.proc !== proc) return;
      this.appendOutput(s, d);
      s.adapter.onOutput(d);
    });
    proc.onExit(({ exitCode }) => {
      if (s.proc !== proc) return; // 已被替换（重启/关闭）
      s.proc = undefined;
      if (mode === 'resume' && exitCode !== 0 && Date.now() - s.spawnedAt < RESUME_FAIL_WINDOW) {
        this.appendOutput(s, `\r\n\x1b[33m${this.L('term.resumeFailed')}\x1b[0m\r\n`);
        s.adapter.onResumeFailed();
        this.spawn(s, 'new');
        return;
      }
      s.info.exitCode = exitCode;
      s.setStatus('exited', msg('msg.exited', { code: exitCode }), true);
    });
  }
}
