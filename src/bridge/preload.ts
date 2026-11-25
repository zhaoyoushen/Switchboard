import { contextBridge, ipcRenderer } from 'electron';
import { BRIDGE_GLOBAL, CALLS, CASTS, FEEDS, type Bridge } from '../common/ipc';

function guard(allowed: Set<string>, name: string) {
  if (!allowed.has(name)) throw new Error(`switchboard: unknown channel "${name}"`);
}

const bridge = {
  call(name: string, ...args: unknown[]) {
    guard(CALLS, name);
    return ipcRenderer.invoke(name, ...args);
  },
  cast(name: string, ...args: unknown[]) {
    guard(CASTS, name);
    ipcRenderer.send(name, ...args);
  },
  feed(name: string, listener: (...args: any[]) => void) {
    guard(FEEDS, name);
    ipcRenderer.on(name, (_event, ...args) => listener(...args));
  },
} as unknown as Bridge;

contextBridge.exposeInMainWorld(BRIDGE_GLOBAL, bridge);
