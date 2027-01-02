import { app, dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { localeForSystem, pickLocale, translate, type TextKey, type Vars } from '../common/locale';
import { agentSpec, orphanSpec } from './agents/catalog';
import { leaveAppImage } from './appImage';
import { HookReceiver } from './hooks/receiver';
import { wireIpc } from './ipc';
import { button, Shell } from './shell';
import { Vault } from './state';
import { SessionHub } from './terminal/hub';

leaveAppImage(process.env);
app.setAppUserModelId('com.yzhao.switchboard');

// SWB_USER_DATA points the app at another data folder, so it can be tried out without touching real sessions.
if (process.env.SWB_USER_DATA) app.setPath('userData', process.env.SWB_USER_DATA);

const dataFolder = app.getPath('userData');

/** Set when this is not a second Switchboard, but the lock that tells could not be made. */
let noFolder = '';
if (!app.requestSingleInstanceLock()) {
  noFolder = whyNotWritable(dataFolder);
  if (!noFolder) {
    app.quit();
    process.exit(0);
  }
}

/** Why nothing can be written in `folder`, '' when it can. */
function whyNotWritable(folder: string): string {
  const probe = path.join(folder, `.write-test-${process.pid}`);
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(probe, '');
    fs.rmSync(probe);
    return '';
  } catch (err: any) {
    return err?.message ?? String(err);
  }
}

// Earlier versions kept their state in state.json — first under the app's old name, "Claude Hub".
const vault = new Vault(dataFolder, [
  path.join(dataFolder, 'state.json'),
  path.join(app.getPath('appData'), 'Claude Hub', 'state.json'),
]);

const locale = () => pickLocale(vault.prefs.locale);
const say = (key: TextKey, vars?: Vars) => translate(locale(), key, vars);

const shell = new Shell({
  locale,
  say,
  alertsOn: () => vault.prefs.alerts,
  sessions: () => hub.views(),
});

const hooks = new HookReceiver(path.join(dataFolder, 'hooks'), (sessionId, event) => hub.hookEvent(sessionId, event));

const hub: SessionHub = new SessionHub(
  {
    vault,
    hooks,
    locale,
    say,
    specFor: (id) => agentSpec(vault.prefs, id) ?? orphanSpec(id, say('session.unknownAgent', { id })),
  },
  {
    output: (id, data) => shell.push('session.output', id, data),
    changed: (view) => {
      shell.push('session.changed', view);
      shell.refreshSummary();
    },
    phaseMoved: (view, previous) => shell.announce(view, previous),
    gone: (id) => {
      shell.push('session.gone', id);
      shell.refreshSummary();
    },
  },
);

app.on('second-instance', () => shell.reveal());
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => shell.allowClose());
app.on('will-quit', (event) => {
  // Windows ends the agents at once, so there the app just quits; see leave() for the others.
  if (process.platform !== 'win32') event.preventDefault();
  void (leaving ??= leave());
});

let leaving: Promise<void> | null = null;

/**
 * Save, stop the agents and only then end the process. Leaving earlier would strand an agent that ignores
 * the hangup — and node-pty would keep this process alive, unseen, for as long as that agent lives.
 */
async function leave() {
  const agentsGone = hub.closeAll();
  hooks.close();
  vault.close();
  shell.dispose();
  if (process.platform === 'win32') return;
  app.releaseSingleInstanceLock(); // the app can be opened again while the last agents wind down
  await agentsGone;
  app.exit();
}

async function main() {
  await app.whenReady();

  // First launch (or a language this build does not know): follow the system language.
  if (pickLocale(vault.prefs.locale) !== vault.prefs.locale) {
    vault.patchPrefs({ locale: localeForSystem(app.getLocale()) });
  }

  if (noFolder) {
    const detail = say('state.noFolderDetail', { path: dataFolder, why: noFolder });
    dialog.showMessageBoxSync({ type: 'error', title: 'Switchboard', message: say('state.noFolder'), detail, buttons: [button(say('state.ok'))] });
    return app.exit(1);
  }

  await hooks.listen();
  wireIpc({ vault, hub, shell, locale, say });
  shell.open();
  hub.reopenSaved();
  shell.refreshSummary();
  if (vault.trouble) shell.tellStateTrouble(vault.trouble);
  vault.watchSaving((trouble) => shell.tellStateTrouble(trouble), () => shell.savingWorks());
}

main().catch((err) => {
  // Without a window there would be nothing to see and nothing to close, only a lock on the next launch.
  console.error(err);
  dialog.showErrorBox('Switchboard', String(err?.stack ?? err));
  app.quit();
});
