import { BrowserWindow, dialog, Menu, Notification, shell as osShell, Tray } from 'electron';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Feeds, Notice } from '../common/ipc';
import { renderNote, type Locale, type TextKey, type Vars } from '../common/locale';
import { isBusy, isCalm, type Phase, type SessionView } from '../common/model';
import type { StateTrouble } from './state';
import { disc, type Hue } from './trayIcon';

const APP_NAME = 'Switchboard';
/** A page that crashes again this soon after a reload is given a pause before the next one. */
const CRASH_LOOP_MS = 10_000;

/**
 * A button label that is shown as it is. GTK replaces labels it knows, like "Cancel" and "OK", by its own in the
 * language of the system; an invisible character at the end keeps it from recognising them.
 */
export const button = (label: string) => (process.platform === 'linux' ? `${label}\u200b` : label);

export interface ShellServices {
  locale(): Locale;
  say(key: TextKey, vars?: Vars): string;
  alertsOn(): boolean;
  sessions(): SessionView[];
}

/** The most pressing phase decides the colour: yellow beats red beats green. */
function summaryHue(views: SessionView[]): Hue {
  const has = (phase: Phase) => views.some((v) => v.phase === phase);
  if (has('blocked')) return 'yellow';
  if (has('working')) return 'red';
  return views.some((v) => v.phase !== 'ended') ? 'green' : 'grey';
}

/** The window, the tray icon and everything else the operating system shows on Switchboard's behalf. */
export class Shell {
  private window: BrowserWindow | null = null;
  private tray: Tray | null = null;
  private leaving = false;
  private asking = false;
  /** All that was told about the state file in this run, whether the user has confirmed it, and whether it is over. */
  private readonly told: { trouble: StateTrouble; seen: boolean; over?: boolean }[] = [];

  constructor(private readonly services: ShellServices) {}

  open() {
    this.openWindow();
    this.tray = new Tray(disc('grey', 16));
    this.tray.setToolTip(APP_NAME);
    this.tray.on('click', () => this.reveal());
    this.relabelTray();
  }

  get browserWindow() {
    return this.window;
  }

  /** The app is quitting for sure: skip the "sessions are still busy" question. */
  allowClose() {
    this.leaving = true;
  }

  dispose() {
    this.tray?.destroy();
    this.tray = null;
  }

  push<K extends keyof Feeds>(name: K, ...args: Parameters<Feeds[K]>) {
    const window = this.window;
    if (window && !window.isDestroyed() && !window.webContents.isCrashed()) window.webContents.send(name, ...args);
  }

  /**
   * Say what became of the saved sessions and settings. The page shows it: a message box would either be modal, and
   * keep the user from the sessions, or could end up behind the window. The same is said once in a run,
   * unless it was over in between.
   */
  tellStateTrouble(trouble: StateTrouble) {
    if (this.told.some((earlier) => !earlier.over && isDeepStrictEqual(earlier.trouble, trouble))) return;
    this.told.push({ trouble, seen: false });
    this.push('notice.changed', this.notices());
  }

  /** Changes get into the state file again: take back that they do not, and keep what else there was to say. */
  savingWorks() {
    for (const entry of this.told) {
      if (entry.trouble.saving !== 'failing') continue;
      if (entry.trouble.why === 'unwritable') entry.over = entry.seen = true;
      else entry.trouble = { ...entry.trouble, saving: 'on' };
    }
    this.push('notice.changed', this.notices());
  }

  /** What the user has not confirmed yet, in the current language. */
  notices(): Notice[] {
    return this.told.flatMap(({ trouble, seen }, id) => (seen ? [] : [{ id, ...this.wordingOf(trouble) }]));
  }

  dismissNotice(id: number) {
    const told = this.told[id];
    if (told) told.seen = true;
    this.push('notice.changed', this.notices());
  }

  private wordingOf({ file, why, keptAs, source, unread, unusable, recovered, partial = [], saving }: StateTrouble): Omit<Notice, 'id'> {
    const { say } = this.services;
    const sound = why === 'none' || why === 'unwritable' || why === 'partly';
    /** The copy could not be renamed, or need not be. */
    const inPlace = (copies: string[]) => copies.includes(`${file}.bak`);
    const reason = {
      unreadable: 'state.whyUnreadable',
      missing: 'state.whyMissing',
      unusable: keptAs || inPlace([...unread, ...unusable, ...partial]) ? 'state.whyUnusable' : 'state.whyNotKept',
      unwritable: 'state.whyUnwritable',
      partly: keptAs ? 'state.whyPartly' : 'state.whyPartlyNotKept',
      none: unread.length ? 'state.whyStillUnread' : recovered.length ? 'state.whyRecovered' : unusable.length ? 'state.whyNowUnusable' : 'state.whyCopyPartly',
    } as const;
    // with a sound file, what is shown did come from it
    const from = sound ? '' : source ? say('state.fromCopy', { source }) : say(unread.length ? 'state.fromUnread' : unusable.length ? 'state.fromUnusable' : 'state.fromNothing');
    const outcome = {
      on: source
        ? [say('state.restored'), say('state.effectRestored', { source })]
        : unread.length
          ? [say('state.unread'), say('state.effectUnread')]
          : recovered.length
            ? [say('state.recovered'), '']
            : why === 'partly' || (sound && !unusable.length)
              ? [say('state.partly'), say('state.effectPartly')]
              : sound
                ? [say('state.unusable'), say('state.effectUnusable')]
                : [say('state.empty'), say('state.effectEmpty')],
      off: [say('state.unsaved'), `${say('state.effectUnsaved')}\n${from}`],
      failing: [say('state.failing'), `${say('state.effectFailing')}\n${from}`.trim()],
    };
    const [message, effect] = outcome[saving];
    const back = recovered.filter((copy) => copy !== source);
    // when saving worked only later on, the next start gives them their new names
    const named = !unusable.some((copy) => copy.startsWith(`${file}.bak-waiting-`));
    const kept = inPlace([...unusable, ...partial]) ? 'state.unusableHeld' : saving === 'on' && named ? 'state.unusableOnce' : 'state.unusableKept';
    const place = keptAs ? say('state.keptAs', { path: keptAs }) : say(why === 'missing' ? 'state.gone' : 'state.untouched', { path: file });
    const detail = [
      say(reason[why]),
      effect,
      back.length ? say(saving === 'on' ? 'state.copyBack' : 'state.copyBackUnsaved', { paths: back.join('\n') }) : '',
      // until their sessions are saved, these copies may be the only place that has them
      saving !== 'on' && (source || back.length) ? say('state.keepCopies') : '',
      partial.length ? say('state.copyPartly', { paths: partial.join('\n') }) : '',
      unread.length ? say('state.copyUnread', { paths: unread.join('\n') }) : '',
      unusable.length ? say('state.copyUnusable', { paths: unusable.join('\n') }) : '',
      (unusable.length || inPlace(partial)) && why !== 'unreadable' ? say(kept) : '',
      why === 'none' ? '' : place,
    ].filter(Boolean);
    return { message, detail: detail.join('\n\n') };
  }

  /** What confirm() does in a page, with buttons in the language of the app. One question at a time. */
  async confirm(message: string): Promise<boolean> {
    const window = this.window;
    if (!window || this.asking) return false;
    const { say } = this.services;
    this.asking = true;
    try {
      const buttons = [say('shell.ok'), say('shell.cancel')].map(button);
      const { response } = await dialog.showMessageBox(window, { type: 'question', title: APP_NAME, message, buttons, defaultId: 0, cancelId: 1, noLink: true });
      return response === 0;
    } finally {
      this.asking = false;
    }
  }

  reveal() {
    const window = this.window;
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  /** Tray menu labels follow the UI language. */
  relabelTray() {
    const { say } = this.services;
    this.tray?.setContextMenu(
      Menu.buildFromTemplate([
        { label: say('shell.trayShow'), click: () => this.reveal() },
        { type: 'separator' },
        { label: say('shell.trayQuit'), click: () => this.window?.close() },
      ]),
    );
  }

  /** Tray icon, taskbar overlay and window title summarise all sessions. */
  refreshSummary() {
    const views = this.services.sessions();
    const count = { blocked: 0, working: 0, calm: 0 };
    for (const view of views) {
      if (view.phase === 'blocked') count.blocked++;
      else if (view.phase === 'working') count.working++;
      else if (isCalm(view.phase)) count.calm++;
    }
    const hue = summaryHue(views);
    const tip = `${APP_NAME} — 🟡 ${count.blocked}  🔴 ${count.working}  🟢 ${count.calm}`;

    this.tray?.setImage(disc(hue, 16));
    this.tray?.setToolTip(tip);
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    window.setOverlayIcon(hue === 'grey' ? null : disc(hue, 16), tip);
    window.setTitle(count.blocked ? this.services.say('app.blockedTitle', { n: count.blocked }) : APP_NAME);
  }

  /** Tell the user, when they are looking elsewhere, that a session needs them or has finished. */
  announce(view: SessionView, previous: Phase) {
    if (!this.services.alertsOn() || !Notification.isSupported()) return;
    const window = this.window;
    if (window?.isVisible() && window.isFocused()) return;

    const { say } = this.services;
    const noteText = renderNote(this.services.locale(), view.note);
    let title: string;
    let body: string;
    let hue: Hue;
    if (view.phase === 'blocked') {
      title = say('shell.blockedTitle', { name: view.title });
      body = noteText || say('shell.blockedBody');
      hue = 'yellow';
      window?.flashFrame(true);
    } else if (view.phase === 'finished' && previous === 'working') {
      title = say('shell.finishedTitle', { name: view.title });
      body = (view.note?.kind === 'prompt' ? view.note.text : noteText) || say('shell.finishedBody');
      hue = 'green';
    } else {
      return;
    }

    const toast = new Notification({ title, body, icon: disc(hue, 64) });
    toast.on('click', () => {
      this.reveal();
      this.push('session.spotlight', view.id);
    });
    toast.show();
  }

  private openWindow() {
    const window = new BrowserWindow({
      width: 1400,
      height: 920,
      minWidth: 640,
      minHeight: 400,
      title: APP_NAME,
      backgroundColor: '#14161a',
      icon: path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.window = window;
    Menu.setApplicationMenu(null);
    void window.loadFile(path.join(__dirname, 'ui', 'index.html'));

    // Links (terminal output, plugin homepages) open in the real browser, never inside the app.
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void osShell.openExternal(url);
      return { action: 'deny' };
    });

    // With the menu removed, the developer shortcuts are wired by hand.
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F12') window.webContents.toggleDevTools();
      else if (input.key === 'F5' && input.control) window.webContents.reload();
      else return;
      event.preventDefault();
    });

    window.on('focus', () => window.flashFrame(false));
    window.on('close', (event) => {
      const busy = this.leaving ? 0 : this.services.sessions().filter((view) => isBusy(view.phase)).length;
      if (!busy) {
        this.leaving = true;
        return;
      }
      event.preventDefault();
      if (!this.asking) void this.confirmLeaving(window, busy);
    });

    // The agents live in this process and carry on without the page: load it again, and it replays them.
    let crashedAt = 0;
    window.webContents.on('render-process-gone', (_event, details) => {
      if (this.leaving || details.reason === 'clean-exit') return;
      console.error(`[window] the page is gone (${details.reason}), loading it again`);
      const pause = Date.now() - crashedAt < CRASH_LOOP_MS ? CRASH_LOOP_MS / 2 : 0;
      crashedAt = Date.now() + pause;
      setTimeout(() => {
        if (!window.isDestroyed()) window.webContents.reload();
      }, pause);
    });
    window.on('closed', () => {
      this.window = null;
    });
  }

  /** Ask without blocking: the agents keep running, and their output and hooks arriving, meanwhile. */
  private async confirmLeaving(window: BrowserWindow, busy: number) {
    const { say } = this.services;
    this.asking = true;
    try {
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning',
        title: APP_NAME,
        message: say('shell.quitQuestion', { n: busy }),
        detail: say('shell.quitDetail'),
        buttons: [say('shell.quit'), say('shell.cancel')].map(button),
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) return;
      this.leaving = true;
      if (!window.isDestroyed()) window.close();
    } finally {
      this.asking = false;
    }
  }
}
