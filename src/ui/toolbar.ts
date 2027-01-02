import { LOCALES, type Locale, type TextKey } from '../common/locale';
import { VIEW_MODES, type ViewMode } from '../common/model';
import { locale, savePrefs, state, t } from './app';
import type { Board, PhaseFilter } from './board';
import { byId, clamp, fillSelect, option, showTop } from './dom';

/** Ready-made grids: columns, rows and what kind of screen they suit. */
const PRESETS: readonly (readonly [cols: number, rows: number, note?: TextKey])[] = [
  [2, 2],
  [3, 3],
  [4, 4, 'toolbar.presetLarge'],
  [8, 8, 'toolbar.presetLarge'],
  [1, 3, 'toolbar.presetTall'],
  [2, 4, 'toolbar.presetTall'],
  [4, 2, 'toolbar.presetWide'],
  [6, 3, 'toolbar.presetWide'],
];

/** The layout, filter and preference controls in the top bar. */
export class Toolbar {
  private readonly viewButtons = [...byId('view-switch').querySelectorAll<HTMLButtonElement>('button')];
  private readonly cols = byId<HTMLInputElement>('matrix-cols');
  private readonly rows = byId<HTMLInputElement>('matrix-rows');
  private readonly presets = byId<HTMLSelectElement>('matrix-presets');
  private readonly rowHeight = byId<HTMLInputElement>('row-height');
  private readonly font = byId<HTMLInputElement>('font-px');
  private readonly language = byId<HTMLSelectElement>('locale');

  /** @param languageChanged called after another UI language was chosen and saved */
  constructor(
    private readonly board: Board,
    languageChanged: () => void,
  ) {
    const prefs = state.prefs;

    // Layout
    for (const button of this.viewButtons) {
      button.addEventListener('click', () => void this.chooseView(button.dataset.view as ViewMode));
    }
    const matrixTyped = () => void this.chooseMatrix(Number(this.cols.value), Number(this.rows.value));
    this.cols.addEventListener('change', matrixTyped);
    this.rows.addEventListener('change', matrixTyped);
    this.presets.addEventListener('change', () => {
      const [cols, rows] = this.presets.value.split('x').map(Number);
      this.presets.value = ''; // back to the "Presets…" caption
      if (cols && rows) void this.chooseMatrix(cols, rows);
    });

    this.rowHeight.value = String(prefs.rowHeight);
    this.rowHeight.addEventListener('input', () => {
      document.documentElement.style.setProperty('--row-height', `${this.rowHeight.value}px`);
    });
    this.rowHeight.addEventListener('change', () => void savePrefs({ rowHeight: Number(this.rowHeight.value) }));

    this.font.value = String(prefs.termFontPx);
    this.font.addEventListener('change', () => {
      const px = clamp(Number(this.font.value), 8, 24, 13);
      this.font.value = String(px);
      board.setFont(px);
      void savePrefs({ termFontPx: px });
    });

    // The counters in the rail are the filter: click one to show only that status, again to clear.
    const counters = [...document.querySelectorAll<HTMLElement>('#tally .tally-item')];
    for (const counter of counters) {
      counter.addEventListener('click', () => board.toggleFilter(counter.dataset.phase as PhaseFilter));
    }
    board.onFilter = (filter) => {
      for (const counter of counters) counter.classList.toggle('on', counter.dataset.phase === filter);
      this.noteFilter();
    };

    const settings = byId<HTMLDialogElement>('settings-dlg');
    byId('open-settings').addEventListener('click', () => showTop(settings));

    // Switches
    const raise = byId<HTMLInputElement>('raise-blocked');
    raise.checked = prefs.raiseBlocked;
    raise.addEventListener('change', async () => {
      await savePrefs({ raiseBlocked: raise.checked });
      board.arrange();
    });
    const alerts = byId<HTMLInputElement>('alerts');
    alerts.checked = prefs.alerts;
    alerts.addEventListener('change', () => void savePrefs({ alerts: alerts.checked }));

    // Language
    fillSelect(this.language, LOCALES.map((entry) => option(entry.code, entry.name)), locale());
    this.language.addEventListener('change', async () => {
      await savePrefs({ locale: this.language.value as Locale });
      languageChanged();
    });

    this.relabel();
    this.sync();
  }

  /** Rebuild the parts whose wording is produced here rather than by `localize`. */
  relabel() {
    const caption = (cols: number, rows: number, note?: TextKey) => `${cols} × ${rows}${note ? ` – ${t(note)}` : ''}`;
    this.presets.replaceChildren(
      option('', t('toolbar.presets')),
      ...PRESETS.map(([cols, rows, note]) => option(`${cols}x${rows}`, caption(cols, rows, note))),
    );
    this.presets.value = '';
    for (const button of this.viewButtons) {
      const name = button.querySelector('span')!.textContent!; // hidden in a narrow window
      button.ariaLabel = name;
      button.title = `${name} · ${t('toolbar.viewTip')}`;
    }
    this.noteFilter();
  }

  /** Say in the bar that a filter is on, so that missing sessions are no surprise. */
  private noteFilter() {
    const filter = this.board.currentFilter();
    const note = byId('filter-note');
    note.hidden = filter === 'any';
    if (filter !== 'any') note.textContent = note.title = t('toolbar.filterNote', { what: t(`phase.${filter}`) });
  }

  /** Make the controls agree with the layout preferences, and the board with both. */
  sync() {
    const { view, matrix } = state.prefs;
    for (const button of this.viewButtons) button.classList.toggle('on', button.dataset.view === view);
    byId('row-height-box').hidden = view !== 'rows';
    byId('matrix-box').hidden = view !== 'matrix';
    this.cols.value = String(matrix.cols);
    this.rows.value = String(matrix.rows);
    this.board.applyView();
  }

  async chooseView(view: ViewMode) {
    state.prefs.view = view;
    this.sync();
    await savePrefs({ view });
  }

  /** Step to the next layout (Alt+L). */
  cycleView() {
    const at = VIEW_MODES.indexOf(state.prefs.view);
    void this.chooseView(VIEW_MODES[(at + 1) % VIEW_MODES.length]);
  }

  private async chooseMatrix(cols: number, rows: number) {
    const matrix = { cols: clamp(cols, 1, 10, 1), rows: clamp(rows, 1, 10, 1) };
    Object.assign(state.prefs, { view: 'matrix', matrix });
    this.sync();
    await savePrefs({ view: 'matrix', matrix });
  }
}
