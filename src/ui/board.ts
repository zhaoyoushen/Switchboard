import { isBusy, isCalm, VIEW_MODES, type Phase, type SessionView } from '../common/model';
import { backend, confirmed, savePrefs, state, t } from './app';
import { byId } from './dom';
import type { RailEntry } from './rail';
import { Tile, type TileOwner } from './tile';

export type PhaseFilter = 'any' | Phase;

const BOARD_PADDING = 20;
const MIN_CELL_HEIGHT = 100;
/** Subtracted from a tile's order to lift it above all others. */
const RAISE = 100_000;

/** The grid of session tiles: which exist, which is focused or maximised, and how they are laid out. */
export class Board implements TileOwner {
  private readonly root = byId('board');
  private readonly blank = byId('blank');
  private readonly tiles = new Map<string, Tile>();
  private focusedId: string | null = null;
  private zoomedId: string | null = null;
  private filter: PhaseFilter = 'any';

  /** Called after the filter changed, so the toolbar can follow. */
  onFilter: (filter: PhaseFilter) => void = () => {};
  /** Called whenever what the session list shows may have changed. */
  onChange: () => void = () => {};

  constructor() {
    // Over a tile the wheel belongs to the terminal (its history). With Shift held, or over a
    // tile header, it scrolls the board instead.
    this.root.addEventListener(
      'wheel',
      (event) => {
        const target = event.target as Element;
        if (!target.closest('.tile') || this.zoomedId) return;
        if (!event.shiftKey && !target.closest('.tile-bar')) return;
        this.root.scrollBy({ top: event.deltaY || event.deltaX });
        event.preventDefault();
        event.stopPropagation();
      },
      { capture: true, passive: false },
    );
    new ResizeObserver(() => this.measure()).observe(this.root); // the window, or the notices below
    byId('unzoom').addEventListener('click', () => this.zoomFocusedOrCurrent());
    this.watchScreenScale();
    setInterval(() => this.tiles.forEach((tile) => tile.tick()), 1000);
  }

  // ── Tiles ──

  all(): Tile[] {
    return [...this.tiles.values()];
  }

  /** One entry per session, for the session list. */
  entries(): RailEntry[] {
    const sequence = this.sequence();
    return this.all().map((tile) => {
      const shown = !tile.root.classList.contains('out');
      return {
        view: tile.view,
        rank: sequence.indexOf(tile.view.id),
        position: shown ? tile.position : 0,
        shown,
        focused: tile.view.id === this.focusedId,
      };
    });
  }

  views(): SessionView[] {
    return this.all().map((tile) => tile.view);
  }

  /** Show a session, creating its tile on first sight. */
  upsert(view: SessionView): Tile {
    const known = this.tiles.get(view.id);
    if (known) {
      known.show(view);
      this.arrange();
      return known;
    }
    const tile = new Tile(view, state.prefs.termFontPx, this);
    this.tiles.set(view.id, tile);
    this.root.append(tile.root);
    // Replay what the session printed before this window knew about it.
    void backend.call('session.scrollback', view.id).then((history) => {
      if (history) tile.write(history);
      tile.catchingUp = false;
    });
    this.arrange();
    return tile;
  }

  remove(id: string) {
    const tile = this.tiles.get(id);
    if (!tile) return;
    if (this.zoomedId === id) this.toggleZoom(id);
    if (this.focusedId === id) this.focusedId = null;
    tile.destroy();
    this.tiles.delete(id);
    this.arrange();
  }

  print(id: string, data: string) {
    const tile = this.tiles.get(id);
    if (tile && !tile.catchingUp) tile.write(data);
  }

  redrawAll() {
    this.tiles.forEach((tile) => tile.redraw());
  }

  setFont(px: number) {
    this.tiles.forEach((tile) => tile.setFont(px));
  }

  // ── TileOwner ──

  focused(tile: Tile) {
    if (this.focusedId === tile.view.id) return;
    this.tiles.get(this.focusedId ?? '')?.root.classList.remove('spot');
    this.focusedId = tile.view.id;
    tile.root.classList.add('spot');
    this.onChange();
  }

  zoomRequested(tile: Tile) {
    this.toggleZoom(tile.view.id);
  }

  async closeRequested(tile: Tile) {
    const { id, title, phase } = tile.view;
    if (isBusy(phase) && !(await confirmed(t('tile.confirmClose', { name: title })))) return;
    void backend.call('session.close', id);
  }

  dropped(sessionId: string, tile: Tile) {
    // take the target's place: coming from before it means landing after it, and the other way round
    const sequence = this.sequence();
    this.move(sessionId, tile.view.id, sequence.indexOf(sessionId) < sequence.indexOf(tile.view.id));
  }

  // ── Order ──

  /** Every session id in the user's order. Sessions never arranged come last, oldest first. */
  private sequence(): string[] {
    const saved = state.prefs.sessionOrder ?? [];
    const place = (tile: Tile) => {
      const at = saved.indexOf(tile.view.id);
      return at < 0 ? saved.length : at;
    };
    return this.all()
      .sort((a, b) => place(a) - place(b) || a.view.born - b.view.born)
      .map((tile) => tile.view.id);
  }

  /** Put a session right before or after another one, and remember the new order. */
  move(sessionId: string, targetId: string, after: boolean) {
    if (sessionId === targetId || !this.tiles.has(sessionId)) return;
    const order = this.sequence().filter((id) => id !== sessionId);
    const at = order.indexOf(targetId);
    if (at < 0) return;
    order.splice(after ? at + 1 : at, 0, sessionId);
    void savePrefs({ sessionOrder: order });
    this.arrange();
  }

  // ── Navigation ──

  /** Bring a session into view and give it the keyboard. */
  goTo(id: string) {
    const tile = this.tiles.get(id);
    if (!tile) return;
    if (this.zoomedId && this.zoomedId !== id) this.toggleZoom(this.zoomedId);
    if (tile.root.classList.contains('out')) this.setFilter('any');
    tile.root.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    tile.focus();
    this.focused(tile);
  }

  goToNth(position: number) {
    const tile = this.visible()[position - 1];
    if (tile) this.goTo(tile.view.id);
  }

  /** Cycle through the sessions that are waiting for the user. */
  goToNextBlocked() {
    const waiting = this.visible().filter((tile) => tile.view.phase === 'blocked');
    if (!waiting.length) return;
    const here = waiting.findIndex((tile) => tile.view.id === this.focusedId);
    this.goTo(waiting[(here + 1) % waiting.length].view.id);
  }

  /** Leave the maximised view (or, with nothing maximised, maximise the focused tile). */
  private zoomFocusedOrCurrent() {
    if (this.zoomedId) this.toggleZoom(this.zoomedId);
    else this.zoomFocused();
  }

  /**
   * Dragging the window to a monitor with a different scale changes devicePixelRatio. Terminals
   * measured for the old scale are then laid out wrongly, so measure and paint them again.
   */
  private watchScreenScale() {
    matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener(
      'change',
      () => {
        this.measure();
        this.tiles.forEach((tile) => tile.repaint());
        this.watchScreenScale();
      },
      { once: true },
    );
  }

  zoomFocused() {
    if (this.focusedId) this.toggleZoom(this.focusedId);
  }

  toggleZoom(id: string) {
    const previous = this.zoomedId ? this.tiles.get(this.zoomedId) : undefined;
    const sameTile = this.zoomedId === id;
    previous?.root.classList.remove('zoomed');
    this.zoomedId = null;

    const tile = this.tiles.get(id);
    if (tile && !sameTile) {
      this.zoomedId = id;
      tile.root.classList.add('zoomed');
    }
    this.root.classList.toggle('zooming', this.zoomedId !== null);
    // a way back that does not depend on the tile's own header being reachable
    byId('unzoom').hidden = this.zoomedId === null;
    tile?.refit();
    tile?.focus();
  }

  // ── Filter & layout ──

  currentFilter() {
    return this.filter;
  }

  setFilter(filter: PhaseFilter) {
    this.filter = filter;
    this.onFilter(filter);
    this.arrange();
  }

  /** Clicking a counter filters by it; clicking again clears the filter. */
  toggleFilter(filter: PhaseFilter) {
    this.setFilter(this.filter === filter ? 'any' : filter);
  }

  /** Reflect the layout preferences in the page. */
  applyView() {
    const { view, rowHeight } = state.prefs;
    for (const mode of VIEW_MODES) this.root.classList.toggle(`view-${mode}`, mode === view);
    document.documentElement.style.setProperty('--row-height', `${rowHeight}px`);
    this.measure();
  }

  /** Apply the filter and the pinning, renumber the tiles and refresh the counters. */
  arrange() {
    const tally = { blocked: 0, working: 0, finished: 0, ended: 0 };
    const sequence = this.sequence();
    for (const tile of this.tiles.values()) {
      const phase = tile.view.phase;
      if (phase === 'blocked') tally.blocked++;
      else if (phase === 'working') tally.working++;
      else if (isCalm(phase)) tally.finished++;
      else tally.ended++;

      const shown = this.filter === 'any' || (this.filter === 'finished' ? isCalm(phase) : phase === this.filter);
      tile.root.classList.toggle('out', !shown);
      const raised = state.prefs.raiseBlocked && phase === 'blocked';
      tile.root.style.order = String(sequence.indexOf(tile.view.id) - (raised ? RAISE : 0));
    }
    this.visible().forEach((tile, n) => tile.setOrdinal(n + 1));

    for (const item of document.querySelectorAll<HTMLElement>('#tally .tally-item')) {
      const count = tally[item.dataset.phase as keyof typeof tally] ?? 0;
      item.querySelector('b')!.textContent = String(count);
      if (item.dataset.phase === 'blocked') item.classList.toggle('lit', count > 0);
    }
    this.blank.hidden = this.tiles.size > 0;
    this.measure();
    this.onChange();
  }

  /** Tiles that pass the filter, in on-screen order. */
  private visible(): Tile[] {
    const rank = (tile: Tile) => Number(tile.root.style.order) || 0;
    return this.all()
      .filter((tile) => !tile.root.classList.contains('out'))
      .sort((a, b) => rank(a) - rank(b) || a.view.born - b.view.born);
  }

  /**
   * Work out the grid's column count and cell height.
   *  matrix – the chosen columns × rows fill exactly one screen; further tiles scroll. Cells keep
   *           their size whatever the number of sessions, because resizing a terminal makes most
   *           TUIs repaint.
   *  fit    – a near-square grid sized so that every tile fits on one screen.
   */
  private measure() {
    const prefs = state.prefs;
    if (!prefs) return; // a resize can arrive before start-up has finished
    let columns = 1;
    let rows = 1;
    if (prefs.view === 'matrix') {
      ({ cols: columns, rows } = prefs.matrix);
    } else if (prefs.view === 'fit') {
      const count = Math.max(1, this.visible().length);
      columns = Math.ceil(Math.sqrt(count));
      rows = Math.ceil(count / columns);
    }
    const gutter = Math.max(columns, rows) >= 5 ? 6 : 10;
    const usable = this.root.clientHeight - BOARD_PADDING - gutter * (rows - 1);
    const style = document.documentElement.style;
    style.setProperty('--columns', String(columns));
    style.setProperty('--gutter', `${gutter}px`);
    style.setProperty('--cell-height', `${Math.max(MIN_CELL_HEIGHT, Math.floor(usable / rows))}px`);
  }
}
