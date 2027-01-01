import type { ITerminalOptions } from '@xterm/xterm';

export const onWindows = (userAgent = navigator.userAgent) => /\bWindows\b/.test(userAgent);

/** ConPTY needs workarounds in xterm.js that would only get in the way of a Unix pty. */
export function ptyOptions(userAgent?: string): ITerminalOptions {
  return onWindows(userAgent) ? { windowsPty: { backend: 'conpty' } } : {};
}

/**
 * A Unix path for an element laid out right-to-left (to cut off long paths at the front). Without the
 * left-to-right marks around it, the leading slash would be drawn at the far end.
 */
export const pathForRtl = (dir: string) => (dir.startsWith('/') ? `\u200e${dir}\u200e` : dir);
