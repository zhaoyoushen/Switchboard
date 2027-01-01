/** Search-path variables that AppRun, the AppImage launcher, puts its own mount folder in front of. */
const SEARCH_PATHS = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR'];

/**
 * Undo what the AppImage launcher did to the environment, so that agents, git and the browser start with
 * the user's own settings instead of looking for libraries and data inside Switchboard's package.
 * Does nothing when the app does not run from an AppImage.
 */
export function leaveAppImage(env: NodeJS.ProcessEnv) {
  const mount = env.APPDIR;
  if (!env.APPIMAGE || !mount) return;
  for (const name of SEARCH_PATHS) {
    const entries = env[name]?.split(':');
    if (!entries) continue;
    const kept = entries.filter((entry) => entry && entry !== mount && !entry.startsWith(`${mount}/`));
    if (kept.length) env[name] = kept.join(':');
    else delete env[name];
  }
  for (const name of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']) delete env[name];
}
