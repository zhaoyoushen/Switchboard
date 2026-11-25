import type { SessionView } from '../common/model';
import { agentOf, noteText, t } from './app';
import { byId, make } from './dom';
import { elapsed, SESSION_DRAG } from './tile';

/** What the rail needs to know about one session. */
export interface RailEntry {
  view: SessionView;
  /** Place in the user's ordering of sessions. */
  rank: number;
  /** Alt+digit position on the board; 0 when the session is filtered out or beyond the ninth. */
  position: number;
  /** Passes the board's current filter. */
  shown: boolean;
  focused: boolean;
}

export interface RailActions {
  entries(): RailEntry[];
  pick(sessionId: string): void;
  /** Put `sessionId` right before or after `targetId` in the ordering. */
  move(sessionId: string, targetId: string, after: boolean): void;
}

interface Line {
  entry: RailEntry;
  status: HTMLElement;
}

/**
 * The session list down the left side: every session with its lamp, name and latest note.
 * Sessions waiting for the user float to the top; a click brings the session up on the board,
 * and dragging an item onto another changes the order of the sessions.
 */
export class Rail {
  private readonly list = byId('roster');
  private lines: Line[] = [];
  /** While an item is being dragged the list is left alone; a redraw asked for meanwhile waits. */
  private dragging = false;
  private stale = false;

  constructor(private readonly actions: RailActions) {
    setInterval(() => this.tick(), 1000);
  }

  draw() {
    if (this.dragging) {
      this.stale = true;
      return;
    }
    const urgency = (entry: RailEntry) => (entry.view.phase === 'blocked' ? 0 : 1);
    const sorted = this.actions.entries().sort((a, b) => urgency(a) - urgency(b) || a.rank - b.rank);

    this.lines = sorted.map((entry) => ({ entry, status: make('div', { class: 'rail-status' }) }));
    this.list.replaceChildren(...this.lines.map((line) => this.item(line)));
    this.tick();
  }

  private item({ entry, status }: Line): HTMLElement {
    const { view } = entry;
    const agent = agentOf(view.agent);
    const tag = make('span', { class: 'agent-tag', text: agent?.tag ?? '?', tip: agent?.label ?? view.agent });
    tag.style.background = agent?.tint ?? '#555';

    const item = make(
      'li',
      { class: 'rail-item', tip: view.dir, click: () => this.actions.pick(view.id) },
      make('i', { class: `lamp ${view.phase}` }),
      make(
        'div',
        { class: 'rail-text' },
        make('div', { class: 'rail-name' }, make('span', { class: 'rail-title', text: view.title }), tag),
        status,
      ),
      make('span', { class: 'ordinal', text: entry.position ? String(entry.position) : '', tip: entry.position ? `Alt+${entry.position}` : '' }),
    );
    item.dataset.phase = view.phase;
    item.classList.toggle('spot', entry.focused);
    item.classList.toggle('dim', !entry.shown);
    this.makeSortable(item, view.id);
    return item;
  }

  /** Drag an item and drop it on the upper or lower half of another to place it before or after. */
  private makeSortable(item: HTMLElement, sessionId: string) {
    const lowerHalf = (event: DragEvent) => {
      const box = item.getBoundingClientRect();
      return event.clientY > box.top + box.height / 2;
    };
    const unmark = () => item.classList.remove('drop-before', 'drop-after');

    item.draggable = true;
    item.addEventListener('dragstart', (event) => {
      if (!event.dataTransfer) return;
      event.dataTransfer.setData(SESSION_DRAG, sessionId);
      event.dataTransfer.effectAllowed = 'move';
      this.dragging = true;
    });
    item.addEventListener('dragend', () => {
      this.dragging = false;
      if (this.stale) this.draw();
      this.stale = false;
    });
    item.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes(SESSION_DRAG)) return;
      event.preventDefault();
      const after = lowerHalf(event);
      item.classList.toggle('drop-before', !after);
      item.classList.toggle('drop-after', after);
    });
    item.addEventListener('dragleave', unmark);
    item.addEventListener('drop', (event) => {
      const dragged = event.dataTransfer?.getData(SESSION_DRAG);
      unmark();
      if (!dragged) return;
      event.preventDefault();
      this.dragging = false; // the move below redraws the list
      this.actions.move(dragged, sessionId, lowerHalf(event));
    });
  }

  /** The second line of each item: how long it has been in its phase, then the note. */
  private tick() {
    const now = Date.now();
    for (const { entry, status } of this.lines) {
      const { view } = entry;
      const note = noteText(view.note);
      const text = `${t(`phase.${view.phase}`)} ${elapsed(now - view.since)}${note ? ` · ${note}` : ''}`;
      if (status.textContent !== text) status.textContent = text;
    }
  }
}
