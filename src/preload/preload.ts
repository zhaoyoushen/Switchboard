import { contextBridge, ipcRenderer } from 'electron';
import type { SwitchboardApi } from '../shared/types';

const api: SwitchboardApi = {
  listSessions: () => ipcRenderer.invoke('sessions:list'),
  listAgents: () => ipcRenderer.invoke('agents:list'),
  saveAgent: (p) => ipcRenderer.invoke('agents:save', p),
  deleteAgent: (id) => ipcRenderer.invoke('agents:delete', id),
  resetAgent: (id) => ipcRenderer.invoke('agents:reset', id),
  createSession: (opts) => ipcRenderer.invoke('sessions:create', opts),
  write: (id, data) => ipcRenderer.send('sessions:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('sessions:resize', id, cols, rows),
  closeSession: (id) => ipcRenderer.invoke('sessions:close', id),
  restartSession: (id) => ipcRenderer.invoke('sessions:restart', id),
  markIdle: (id) => ipcRenderer.send('sessions:markIdle', id),
  getBuffer: (id) => ipcRenderer.invoke('sessions:buffer', id),
  pickDir: (defaultPath) => ipcRenderer.invoke('dialog:pickDir', defaultPath),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  onData: (cb) => ipcRenderer.on('session:data', (_e, id, data) => cb(id, data)),
  onUpdate: (cb) => ipcRenderer.on('session:update', (_e, info) => cb(info)),
  onRemoved: (cb) => ipcRenderer.on('session:removed', (_e, id) => cb(id)),
  onFocusSession: (cb) => ipcRenderer.on('session:focus', (_e, id) => cb(id)),
  skillsScan: () => ipcRenderer.invoke('skills:scan'),
  skillsMarket: (host, refresh) => ipcRenderer.invoke('skills:market', host, refresh),
  skillsMarketUpdate: (host) => ipcRenderer.invoke('skills:marketUpdate', host),
  skillsMarketAdd: (source) => ipcRenderer.invoke('skills:marketAdd', source),
  pluginAction: (action, id, opts) => ipcRenderer.invoke('skills:pluginAction', action, id, opts),
  readSkill: (file) => ipcRenderer.invoke('skills:read', file),
  copyToCodex: (file) => ipcRenderer.invoke('skills:copyToCodex', file),
  showInFolder: (p) => ipcRenderer.send('skills:showInFolder', p),
};

contextBridge.exposeInMainWorld('sb', api);
