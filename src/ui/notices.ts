import type { Notice } from '../common/ipc';
import { backend, t } from './app';
import { byId, make } from './dom';

/**
 * What the user has to know about the saved sessions and settings, below the board. It takes room from the board
 * instead of covering it, and stays until the user says so: the main process keeps the list, so a page that is
 * loaded again shows the same. It never takes the focus by itself; F6 goes there and back.
 */
export class Notices {
  private readonly root = byId('notices');
  /** Where the focus was before F6. */
  private before: HTMLElement | null = null;

  constructor() {
    backend.feed('notice.changed', (notices) => this.draw(notices));
  }

  /** At start, and when the language has changed. */
  async refresh() {
    this.draw(await backend.call('notice.all'));
  }

  /** A key was pressed. Was it F6, with anywhere to go? Otherwise it is for the terminal, like F6 with Shift or Ctrl. */
  toggleFocus({ key, altKey, ctrlKey, metaKey, shiftKey }: KeyboardEvent): boolean {
    if (key !== 'F6' || altKey || ctrlKey || metaKey || shiftKey) return false;
    if (this.root.hidden || document.querySelector('dialog[open]')) return false;
    const { activeElement } = document;
    if (this.root.contains(activeElement)) this.leave();
    else {
      this.before = activeElement as HTMLElement | null;
      this.root.querySelector('button')!.focus();
    }
    return true;
  }

  private leave() {
    this.before?.focus();
    this.before = null;
  }

  private draw(notices: Notice[]) {
    const inside = this.root.contains(document.activeElement);
    this.root.replaceChildren(
      ...notices.map(({ id, message, detail }) =>
        make(
          'section',
          {},
          make(
            'header',
            {},
            make('strong', { text: message }),
            make('button', { class: 'accent', text: t('state.ok'), tip: 'F6', click: () => backend.cast('notice.dismiss', id) }),
          ),
          make('p', { text: detail }),
        ),
      ),
    );
    this.root.hidden = !notices.length;
    if (!inside) return;
    const next = this.root.querySelector('button');
    if (next) next.focus();
    else this.leave();
  }
}
