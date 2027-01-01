/** How long a hung-up process may take to wind down before it is killed outright. */
const HANGUP_GRACE_MS = 3000;
/** Nobody waits longer than this for a process to go away. */
const EXIT_WAIT_MS = 5000;
const POLL_MS = 50;

/**
 * Signal the process group led by `pid`; signal 0 only asks whether anyone is left. False when nobody is.
 * A process just forked may not lead its group yet, so `pid` alone is tried as well.
 */
function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, signal);
      return true;
    } catch (err: any) {
      if (err?.code === 'EPERM') return true; // there, but someone else's
    }
  }
  return false;
}

/**
 * End a process started on a Unix pty together with what it started in its group, such as the program behind
 * a wrapper script: hang up first, kill whoever is left after a while. Settles when all of them are gone
 * (or, should one cling on even then, after EXIT_WAIT_MS).
 */
export function endProcessGroup(pid: number): Promise<void> {
  const since = Date.now();
  let killed = false;
  signalGroup(pid, 'SIGHUP');
  return new Promise((resolve) => {
    const look = () => {
      const waited = Date.now() - since;
      if (!signalGroup(pid, 0) || waited >= EXIT_WAIT_MS) return resolve();
      if (!killed && waited >= HANGUP_GRACE_MS) {
        killed = true;
        signalGroup(pid, 'SIGKILL');
      }
      setTimeout(look, POLL_MS);
    };
    look();
  });
}
