import { AgentsDialog } from './agentsDialog';
import { backend, loadState, localize } from './app';
import { Board } from './board';
import { byId, showTop } from './dom';
import { ExtPanel } from './ext/panel';
import { LaunchDialog } from './launchDialog';
import { Notices } from './notices';
import { Rail } from './rail';
import { isBoardShortcut } from './tile';
import { Toolbar } from './toolbar';

async function start() {
  await loadState();
  localize();

  const board = new Board();
  const rail = new Rail({
    entries: () => board.entries(),
    pick: (id) => board.goTo(id),
    move: (id, target, after) => board.move(id, target, after),
  });
  board.onChange = () => rail.draw();

  const agentsDialog = new AgentsDialog(() => {
    board.redrawAll(); // badges and colours on the tiles come from the agent definitions
    rail.draw();
    launchDialog.refresh();
  });
  const launchDialog = new LaunchDialog({
    manageAgents: (selected) => void agentsDialog.open(selected),
    launched: (session) => {
      const tile = board.upsert(session);
      // let the tile take its place in the layout before scrolling to it
      setTimeout(() => board.goTo(tile.view.id), 50);
    },
  });
  const extPanel = new ExtPanel({
    sessions: () => board.views(),
    reboot: (id) => backend.call('session.reboot', id),
  });
  const notices = new Notices();
  const toolbar = new Toolbar(board, () => {
    localize();
    toolbar.relabel();
    board.redrawAll();
    rail.draw();
    launchDialog.refresh();
    agentsDialog.refresh();
    void notices.refresh();
  });

  byId('new-session').addEventListener('click', () => void launchDialog.open());
  byId('open-agents').addEventListener('click', () => void agentsDialog.open());
  byId('open-ext').addEventListener('click', () => void extPanel.open());
  byId('open-help').addEventListener('click', () => showTop(byId('help-dlg')));

  // Alt+key shortcuts. Caught before the focused terminal sees them; AltGr (Ctrl+Alt) is left alone.
  const shortcuts: Record<string, () => void> = {
    n: () => void launchDialog.open(),
    y: () => board.goToNextBlocked(),
    m: () => board.zoomFocused(),
    l: () => toolbar.cycleView(),
  };
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'F6' && notices.toggleFocus()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!isBoardShortcut(event) || launchDialog.isOpen || agentsDialog.isOpen) return;
      const digit = /^Digit([1-9])$/.exec(event.code);
      if (digit) board.goToNth(Number(digit[1]));
      else shortcuts[event.key.toLowerCase()]?.();
      event.preventDefault();
      event.stopPropagation();
    },
    { capture: true },
  );

  // These listeners are called across the context bridge, which tries to copy whatever they return:
  // they must return nothing.
  backend.feed('session.changed', (view) => {
    board.upsert(view);
  });
  backend.feed('session.gone', (id) => {
    board.remove(id);
  });
  backend.feed('session.output', (id, data) => {
    board.print(id, data);
  });
  backend.feed('session.spotlight', (id) => {
    board.goTo(id);
  });

  for (const view of await backend.call('session.all')) board.upsert(view);
  board.arrange();
  await notices.refresh();
}

void start();
