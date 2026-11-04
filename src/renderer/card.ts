import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import type { AgentInfo, SwitchboardApi, SessionInfo } from '../shared/types';
import type { I18nKey } from '../shared/i18n';
import { applyI18n, L, TR } from './lang';

declare const sb: SwitchboardApi;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** 标记元素的文字 / 提示来自哪个翻译 key，切换语言时由 applyI18n 刷新 */
function i18n<T extends HTMLElement>(e: T, opts: { text?: I18nKey; title?: I18nKey }): T {
  if (opts.text) e.dataset.i18n = opts.text;
  if (opts.title) e.dataset.i18nTitle = opts.title;
  return e;
}

export function fmtDuration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h${String(m % 60).padStart(2, '0')}m`;
}

export interface CardHandlers {
  getAgent(id: string): AgentInfo | undefined;
  onFocus(card: Card): void;
  onToggleMax(card: Card): void;
  onClose(card: Card): void;
}

/** 一个会话卡片：标题栏 + xterm 终端 */
export class Card {
  readonly el = el('section', 'card');
  readonly term: Terminal;
  info: SessionInfo;
  /** 还没拿到历史输出前，丢弃实时数据（历史快照里已经包含） */
  pending = true;

  private fit = new FitAddon();
  private head = el('div', 'card-head');
  private dot = el('i', 'dot');
  private idx = el('span', 'idx');
  private badgeEl = el('span', 'badge');
  private nameEl = el('span', 'name');
  private titleEl = el('span', 'title');
  private cwdEl = el('span', 'cwd');
  private elapsedEl = el('span', 'elapsed');
  private msgEl = el('span', 'msg');
  private termWrap = el('div', 'term-wrap');
  private termEl = el('div', 'term');
  private overlay = el('div', 'exited-overlay');
  private ro: ResizeObserver;
  private lastSize = '';
  private fitQueued = false;

  constructor(info: SessionInfo, fontSize: number, private h: CardHandlers) {
    this.info = info;
    this.el.dataset.id = info.id;

    // ── 标题栏 ──
    i18n(this.dot, { title: 'card.dot.title' });
    this.dot.addEventListener('click', (e) => {
      e.stopPropagation();
      sb.markIdle(this.info.id);
    });
    const btns = el('div', 'btns');
    const bMax = i18n(el('button', '', '⤢'), { title: 'card.max.title' });
    bMax.onclick = () => this.h.onToggleMax(this);
    const bRestart = i18n(el('button', '', '↻'), { title: 'card.restart.title' });
    bRestart.onclick = () => sb.restartSession(this.info.id);
    const bClose = i18n(el('button', 'close', '✕'), { title: 'card.close.title' });
    bClose.onclick = () => this.h.onClose(this);
    btns.append(bMax, bRestart, bClose);
    this.head.append(this.dot, this.idx, this.badgeEl, this.nameEl, this.titleEl, this.cwdEl, this.elapsedEl, this.msgEl, btns);
    this.head.addEventListener('dblclick', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      this.h.onToggleMax(this);
    });
    this.head.addEventListener('mousedown', () => this.focus());

    // ── 终端 ──
    this.term = new Terminal({
      fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, 'Microsoft YaHei Mono', monospace",
      fontSize,
      lineHeight: 1.15,
      scrollback: 10000,
      cursorBlink: true,
      allowProposedApi: true,
      windowsPty: { backend: 'conpty' },
      theme: {
        background: '#0f1115',
        foreground: '#d7dae0',
        cursor: '#d97757',
        selectionBackground: '#3b4252',
        black: '#1b1e24',
        brightBlack: '#5c6370',
      },
    });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri)));
    this.term.onData((d) => sb.write(this.info.id, d));
    // Claude 会把会话摘要写进终端标题（前面带一个旋转图标），显示在名称后面
    this.term.onTitleChange((t) => {
      const title = t.replace(/^[^\p{L}\p{N}]+/u, '').trim();
      // 只显示有意义的标题（忽略程序路径、默认名之类）
      const boring = !title || /^(claude code|codex)$/i.test(title) || /[\\/]|\.exe$/i.test(title);
      this.titleEl.textContent = boring ? '' : title;
      this.titleEl.title = title;
    });
    this.term.attachCustomKeyEventHandler((e) => this.keyHandler(e));

    this.overlay.hidden = true;
    const bRe = i18n(el('button', 'primary'), { text: 'card.restart' });
    bRe.onclick = () => sb.restartSession(this.info.id);
    this.overlay.append(i18n(el('span'), { text: 'card.exited' }), bRe);

    this.termWrap.append(this.termEl, this.overlay);
    this.el.append(this.head, this.termWrap);
    applyI18n(this.el);
    this.term.open(this.termEl);
    this.term.textarea?.addEventListener('focus', () => this.h.onFocus(this));

    // 右键：有选中就复制，否则粘贴（和 Windows Terminal 一样）
    this.termWrap.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.term.hasSelection()) {
        navigator.clipboard.writeText(this.term.getSelection());
        this.term.clearSelection();
      } else {
        this.pasteFromClipboard();
      }
    });

    this.ro = new ResizeObserver(() => this.scheduleFit());
    this.ro.observe(this.termWrap);
    this.update(info);
  }

  private keyHandler(e: KeyboardEvent): boolean {
    if (e.type !== 'keydown') return true;
    // Alt+数字/字母 是 Switchboard 的快捷键（不含 Ctrl，避免和 AltGr 冲突）
    if (e.altKey && !e.ctrlKey && !e.shiftKey && (/^Digit[1-9]$/.test(e.code) || ['n', 'y', 'm', 'l'].includes(e.key.toLowerCase())))
      return false;
    // Ctrl+C：有选中内容时复制，否则照常发送中断
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c' && this.term.hasSelection()) {
      navigator.clipboard.writeText(this.term.getSelection());
      this.term.clearSelection();
      e.preventDefault();
      return false;
    }
    // Ctrl+V / Ctrl+Shift+V：粘贴文本；剪贴板里没有文本（例如截图）时把 Ctrl+V 交给 claude 处理图片粘贴
    if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      this.pasteFromClipboard(true);
      return false;
    }
    // Shift+Enter：在输入框里换行
    if (e.shiftKey && !e.ctrlKey && !e.altKey && e.key === 'Enter') {
      e.preventDefault();
      sb.write(this.info.id, '\x1b\r');
      return false;
    }
    return true;
  }

  private async pasteFromClipboard(fallbackCtrlV = false) {
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch {
      /* 无权限 */
    }
    if (text) this.term.paste(text);
    else if (fallbackCtrlV) sb.write(this.info.id, '\x16');
  }

  update(info: SessionInfo) {
    this.info = info;
    const st = info.status;
    this.el.classList.remove('st-idle', 'st-done', 'st-running', 'st-waiting', 'st-exited');
    this.el.classList.add(`st-${st}`);
    this.dot.className = `dot ${st}`;
    this.nameEl.textContent = info.name;
    const agent = this.h.getAgent(info.agentId);
    this.badgeEl.textContent = agent?.badge ?? '?';
    this.badgeEl.style.background = agent?.color ?? '#555';
    this.badgeEl.title = agent?.name ?? info.agentId;
    this.cwdEl.textContent = info.cwd;
    this.cwdEl.title = info.cwd;
    const m = TR(info.lastMessage);
    this.msgEl.textContent = m;
    this.msgEl.title = m;
    this.overlay.hidden = st !== 'exited';
    this.tick();
  }

  tick() {
    this.elapsedEl.textContent = `${L(`status.${this.info.status}`)} ${fmtDuration(Date.now() - this.info.statusSince)}`;
  }

  /** 切换语言后刷新卡片上的文字 */
  relabel() {
    applyI18n(this.el);
    this.update(this.info);
  }

  setIndex(n: number) {
    this.idx.textContent = n <= 9 ? String(n) : '';
    this.idx.title = n <= 9 ? `Alt+${n}` : '';
  }

  write(data: string) {
    this.term.write(data);
  }

  focus() {
    this.term.focus();
  }

  setFontSize(px: number) {
    this.term.options.fontSize = px;
    this.scheduleFit();
  }

  scheduleFit() {
    if (this.fitQueued) return;
    this.fitQueued = true;
    requestAnimationFrame(() => {
      this.fitQueued = false;
      this.fitNow();
    });
  }

  fitNow() {
    if (!this.termWrap.offsetWidth || !this.termWrap.offsetHeight) return; // 不可见
    const dims = this.fit.proposeDimensions();
    if (!dims || !isFinite(dims.cols) || !isFinite(dims.rows)) return;
    const cols = Math.max(20, dims.cols);
    const rows = Math.max(4, dims.rows);
    const key = `${cols}x${rows}`;
    if (key === this.lastSize) return;
    this.lastSize = key;
    this.term.resize(cols, rows);
    sb.resize(this.info.id, cols, rows);
  }

  dispose() {
    this.ro.disconnect();
    this.term.dispose();
    this.el.remove();
  }
}
