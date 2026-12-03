'use strict';
const {contextBridge, ipcRenderer, webUtils} = require('electron');
const subscribe = (channel, listener) => {
  if (typeof listener !== 'function') throw new TypeError('listener must be a function');
  const handler = (_event, value) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};
const automaticListeners = new Set(), automaticPending = new Map();
let flushReadingStorage;
ipcRenderer.on('yixu:flush-reading-storage', async (_event, id) => {
  let ok = false;
  try {
    if (flushReadingStorage) { await flushReadingStorage(); ok = true; }
  } catch { /* The current renderer retains its unsaved text. */ }
  await ipcRenderer.invoke('yixu:reading-storage-flushed', id, ok).catch(() => {});
});
ipcRenderer.on('yixu:auto-reading-request', (_event, request) => {
  automaticPending.set(request.id, request);
  for (const listener of automaticListeners) listener(request);
});
contextBridge.exposeInMainWorld('yixuDesktop', Object.freeze({
  integratedTitleBar: process.platform === 'win32',
  popupApplicationMenu: (group, x, y) => ipcRenderer.invoke('yixu:popup-application-menu', group, x, y),
  onApplicationSettingsRequested: listener => subscribe('yixu:application-settings-requested', listener),
  getLanguage: () => ipcRenderer.invoke('yixu:get-language'),
  setLanguage: language => ipcRenderer.invoke('yixu:set-language', language),
  getAppearance: () => ipcRenderer.invoke('yixu:get-appearance'),
  setAppearance: value => ipcRenderer.invoke('yixu:set-appearance', value),
  getWindowState: () => ipcRenderer.invoke('yixu:window-state'),
  getStartupPalette: () => ipcRenderer.invoke('yixu:get-startup-palette'),
  getStartupStatus: () => ipcRenderer.invoke('yixu:startup-status'),
  chooseReadingStorageLocation: () => ipcRenderer.invoke('yixu:choose-reading-storage-location'),
  onBeforeReadingStorageChange: listener => {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    flushReadingStorage = listener;
    return () => { if (flushReadingStorage === listener) flushReadingStorage = undefined; };
  },
  chooseReadingProjectDirectory: current => ipcRenderer.invoke('yixu:choose-reading-project-directory',current),
  openReadingProjectDirectory: directory => ipcRenderer.invoke('yixu:open-reading-project-directory',directory),
  useLocalLibrary: () => ipcRenderer.invoke('yixu:use-local-library'),
  chooseProjectDirectory: current => ipcRenderer.invoke('yixu:choose-project-directory',current),
  getSourceFilePath: file => webUtils.getPathForFile(file),
  openSourceFileDirectory: filename => ipcRenderer.invoke('yixu:open-source-file-directory',filename),
  onWindowStateChanged: listener => subscribe('yixu:window-state-changed', listener),
  onAutoReadingRequested: listener => {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    automaticListeners.add(listener);
    ipcRenderer.invoke('yixu:auto-reader-ready', true).catch(() => {});
    for (const request of automaticPending.values()) listener(request);
    return () => { automaticListeners.delete(listener); if (!automaticListeners.size) ipcRenderer.invoke('yixu:auto-reader-ready', false).catch(() => {}); };
  },
  respondAutoReading: (id, result) => { automaticPending.delete(id); return ipcRenderer.invoke('yixu:auto-reading-result', id, result); },
  onLifecycleStatus: listener => subscribe('yixu:lifecycle-status', listener),
}));
