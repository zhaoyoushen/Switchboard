import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { withoutThreadId, type SessionView } from '../common/model';
import { agentOf, backend, keyedText, localize, noteText, t } from './app';
import { make } from './dom';
import { pathForRtl, ptyOptions } from './platform';

const TERMINAL_LOOK = {
  fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, 'Microsoft YaHei Mono', monospace",
  lineHeight: 1.15,
  theme: {
    background: '#0f1115',
    foreground: '#d7dae0',
    cursor: '#d97757',
    selectionBackground: '#3b4252',
    black: '#1b1e24',
    brightBlack: '#5c6370',
  },
};

/** Drag-and-drop type carrying a session id (tile headers and rail items). */
export const SESSION_DRAG = 'application/x-switchboard-session';

const MIN_COLS = 20;
const MIN_ROWS = 4;

/** Keys the board handles itself (Alt+digit, Alt+N/Y/M/L); the terminal must let them through. */
export function isBoardShortcut(event: KeyboardEvent): boolean {
  if (!event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return false; // Ctrl+Alt is AltGr
  return /^Digit[1-9]$/.test(event.code) || /^[nyml]$/i.test(event.key);
}

/** "42s", "3m07s", "2h05m" */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${pad(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h${pad(minutes % 60)}m`;
}

export interface TileOwner {
  focused(tile: Tile): void;
  zoomRequested(tile: Tile): void;
  closeRequested(tile: Tile): void;
  /** The session `sessionId` was dragged onto `tile`. */
  dropped(sessionId: string, tile: Tile): void;
}

/** One session on the board: a header with its status and a live terminal underneath. */
export class Tile {
  readonly root = make('section', { class: 'tile' });
  view: SessionView;
  /** While the scrollback is being fetched, live output is skipped (the scrollback includes it). */
  catchingUp = true;

  private readonly terminal: Terminal;
  private readonly fitter = new FitAddon();
  private readonly lamp = keyedText(make('i', { class: 'lamp' }), { tip: 'tile.lampTip' });
  private readonly ordinal = make('span', { class: 'ordinal' });
  private readonly agentTag = make('span', { class: 'agent-tag' });
  private readonly name = make('span', { class: 'tile-name' });
  private readonly heading = make('span', { class: 'tile-heading' });
  private readonly dir = make('span', { class: 'tile-dir' });
  private readonly clock = make('span', { class: 'tile-clock' });
  private readonly note = make('span', { class: 'tile-note' });
  private readonly bar: HTMLElement;
  private readonly body = make('div', { class: 'tile-body' });
  private readonly endedBox: HTMLElement;
  private readonly sizeWatch: ResizeObserver;
  /** Alt+digit position among the visible tiles (0 when it has none). */
  position = 0;
  private size = '';
  private fitPending = false;

  constructor(view: SessionView, fontPx: number, owner: TileOwner) {
    this.view = view;
    this.root.dataset.session = view.id;
    const id = () => this.view.id;
    const reboot = () => void backend.call('session.reboot', id());

    // Header
    this.lamp.addEventListener('click', (event) => {
      event.stopPropagation();
      backend.cast('session.rest', id());
    });
    const tools = make(
      'div',
      { class: 'tile-tools' },
      keyedText(make('button', { class: 'zoom', text: '⤢', click: () => owner.zoomRequested(this) }), { tip: 'tile.zoomTip' }),
      keyedText(make('button', { class: 'reboot', text: '↻', click: reboot }), { tip: 'tile.rebootTip' }),
      keyedText(make('button', { class: 'danger', text: '✕', click: () => owner.closeRequested(this) }), { tip: 'tile.closeTip' }),
    );
    const bar = (this.bar = make('header', { class: 'tile-bar' }, this.lamp, this.ordinal, this.agentTag, this.name, this.heading, this.dir, this.clock, this.note, tools));
    bar.addEventListener('mousedown', () => this.focus());

    // Reordering: drag a header and drop it on another tile to take that tile's place.
    const carriesSession = (event: DragEvent) => event.dataTransfer?.types.includes(SESSION_DRAG) ?? false;
    bar.draggable = true;
    bar.addEventListener('dragstart', (event) => {
      if (!event.dataTransfer) return;
      event.dataTransfer.setData(SESSION_DRAG, id());
      event.dataTransfer.effectAllowed = 'move';
    });
    this.root.addEventListener('dragover', (event) => {
      if (!carriesSession(event)) return;
      event.preventDefault();
      this.root.classList.add('drop-target');
    });
    this.root.addEventListener('dragleave', (event) => {
      if (!this.root.contains(event.relatedTarget as Node | null)) this.root.classList.remove('drop-target');
    });
    this.root.addEventListener('drop', (event) => {
      this.root.classList.remove('drop-target');
      const dragged = event.dataTransfer?.getData(SESSION_DRAG);
      if (!dragged) return;
      event.preventDefault();
      owner.dropped(dragged, this);
    });
    bar.addEventListener('dblclick', (event) => {
      if (!(event.target as Element).closest('button')) owner.zoomRequested(this);
    });

    // Terminal
    const mount = make('div', { class: 'tile-term' });
    this.endedBox = make(
      'div',
      { class: 'tile-ended' },
      keyedText(make('span', { class: 'wide' }), { text: 'tile.ended' }),
      keyedText(
        make('button', { class: 'accent', click: reboot }, keyedText(make('span', { class: 'wide' }), { text: 'tile.reboot' }), make('span', { class: 'narrow', text: '↻' })),
        { tip: 'tile.rebootTip' },
      ),
    );
    this.endedBox.hidden = true;
    this.body.append(mount, this.endedBox);
    this.root.append(bar, this.body);
    localize(this.root);

    this.terminal = new Terminal({
      ...TERMINAL_LOOK,
      fontSize: fontPx,
      scrollback: 10_000,
      cursorBlink: true,
      allowProposedApi: true,
      ...ptyOptions(),
    });
    this.terminal.loadAddon(this.fitter);
    this.terminal.loadAddon(new WebLinksAddon((_event, link) => window.open(link)));
    this.terminal.onData((data) => backend.cast('session.input', id(), data));
    this.terminal.onTitleChange((title) => this.showTerminalTitle(title));
    this.terminal.attachCustomKeyEventHandler((event) => this.filterKey(event));
    this.terminal.open(mount);
    this.terminal.textarea?.addEventListener('focus', () => owner.focused(this));

    // Right button, as in Windows Terminal: copy the selection if there is one, paste otherwise.
    this.body.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (!this.copySelection()) void this.paste(false);
    });

    this.sizeWatch = new ResizeObserver(() => this.refit());
    this.sizeWatch.observe(this.body);
    this.show(view);
  }

  /** Take a new snapshot of the session and redraw the header. */
  show(view: SessionView) {
    this.view = view;
    const agent = agentOf(view.agent);
    const note = noteText(view.note);

    this.root.dataset.phase = view.phase;
    this.lamp.className = `lamp ${view.phase}`;
    this.name.textContent = this.name.title = this.bar.title = view.title;
    this.agentTag.textContent = agent?.tag ?? '?';
    this.agentTag.title = agent?.label ?? view.agent;
    this.agentTag.style.background = agent?.tint ?? '#555';
    this.dir.textContent = pathForRtl(view.dir);
    this.dir.title = view.dir;
    this.note.textContent = this.note.title = note;
    this.endedBox.hidden = view.phase !== 'ended';
    this.tick();
  }

  /** Redraw after the language (or the agent list) changed. */
  redraw() {
    localize(this.root);
    this.show(this.view);
  }

  tick() {
    this.clock.textContent = `${t(`phase.${this.view.phase}`)} ${elapsed(Date.now() - this.view.since)}`;
  }

  /** Position among the visible tiles; the first nine can be reached with Alt+digit. */
  setOrdinal(position: number) {
    const reachable = position <= 9;
    this.position = reachable ? position : 0;
    this.ordinal.textContent = reachable ? String(position) : '';
    this.ordinal.title = reachable ? `Alt+${position}` : '';
  }

  write(data: string) {
    this.terminal.write(data);
  }

  focus() {
    this.terminal.focus();
  }

  setFont(px: number) {
    this.terminal.options.fontSize = px;
    this.refit();
  }

  /** Match the terminal grid to the tile's size on the next frame (many requests collapse into one). */
  refit() {
    if (this.fitPending) return;
    this.fitPending = true;
    requestAnimationFrame(() => {
      this.fitPending = false;
      if (!this.body.offsetWidth || !this.body.offsetHeight) return; // not on screen
      const proposal = this.fitter.proposeDimensions();
      if (!proposal || !Number.isFinite(proposal.cols) || !Number.isFinite(proposal.rows)) return;
      const cols = Math.max(MIN_COLS, proposal.cols);
      const rows = Math.max(MIN_ROWS, proposal.rows);
      if (this.size === `${cols}×${rows}`) return;
      this.size = `${cols}×${rows}`;
      this.terminal.resize(cols, rows);
      backend.cast('session.fit', this.view.id, cols, rows);
    });
  }

  /** Lay out and paint from scratch, e.g. after the window moved to a screen with another scale. */
  repaint() {
    this.size = '';
    this.refit();
    this.terminal.refresh(0, this.terminal.rows - 1);
  }

  destroy() {
    this.sizeWatch.disconnect();
    this.terminal.dispose();
    this.root.remove();
  }

  /**
   * Claude puts a summary of the conversation in the terminal title, after a spinner glyph.
   * Show it next to the name unless it is just a program name or path.
   */
  private showTerminalTitle(raw: string) {
    const title = withoutThreadId(raw.replace(/^[^\p{L}\p{N}]+/u, '').trim());
    const dull = title === '' || /^(claude code|codex)$/i.test(title) || /[\\/]/.test(title) || /\.exe$/i.test(title);
    this.heading.textContent = dull ? '' : title;
    this.heading.title = title;
  }

  /** Decide which keys the terminal may consume. Returning false keeps a key away from it. */
  private filterKey(event: KeyboardEvent): boolean {
    if (event.type !== 'keydown') return true;
    if (isBoardShortcut(event)) return false;

    const key = event.key.toLowerCase();
    const onlyCtrl = event.ctrlKey && !event.altKey && !event.shiftKey;

    // Ctrl+C copies when something is selected; otherwise it interrupts, as usual.
    if (onlyCtrl && key === 'c' && this.copySelection()) {
      event.preventDefault();
      return false;
    }
    // Ctrl+V and Ctrl+Shift+V paste text. With no text on the clipboard (a screenshot, say)
    // the raw Ctrl+V goes to the agent, which may know how to paste an image.
    if (event.ctrlKey && !event.altKey && key === 'v') {
      event.preventDefault();
      void this.paste(true);
      return false;
    }
    // Shift+Enter: a line break in the agent's input box rather than "send".
    if (event.shiftKey && !event.ctrlKey && !event.altKey && event.key === 'Enter') {
      event.preventDefault();
      backend.cast('session.input', this.view.id, '\x1b\r');
      return false;
    }
    return true;
  }

  private copySelection(): boolean {
    if (!this.terminal.hasSelection()) return false;
    void navigator.clipboard.writeText(this.terminal.getSelection());
    this.terminal.clearSelection();
    return true;
  }

  private async paste(forwardWhenEmpty: boolean) {
    const text = await navigator.clipboard.readText().catch(() => '');
    if (text) this.terminal.paste(text);
    else if (forwardWhenEmpty) backend.cast('session.input', this.view.id, '\x16');
  }
}
