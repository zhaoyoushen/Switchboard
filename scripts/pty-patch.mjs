// A correction to node-pty that is applied before it is compiled for Linux (see pty-linux.mjs).
//
// forkpty(3) opens the master side of a terminal without the close-on-exec mark, so every agent started later
// inherits the terminals of the earlier ones. A terminal hangs up only when its last master is closed: should
// Switchboard be killed while one agent ignores the hangup, that agent keeps the others alive as well.
export const VERSION = '1.1.0';

const FORK = '  pid = forkpty(&master, nullptr, static_cast<termios*>(term), static_cast<winsize*>(&winp));\n';
const MARK = `${FORK}  if (pid > 0) fcntl(master, F_SETFD, FD_CLOEXEC); // Switchboard: see scripts/pty-patch.mjs\n`;

/** src/unix/pty.cc with the mark. Throws when it is not the source this was written for. */
export function patched(source, version) {
  if (version !== VERSION) throw new Error(`node-pty is ${version}; scripts/pty-patch.mjs was written for ${VERSION}: check whether it is still needed`);
  if (source.includes(MARK)) return source;
  if (source.split(FORK).length !== 2 || !source.includes('#include <fcntl.h>')) throw new Error('scripts/pty-patch.mjs does not fit the source of node-pty');
  return source.replace(FORK, MARK);
}
