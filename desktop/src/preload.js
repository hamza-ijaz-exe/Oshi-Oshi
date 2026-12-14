'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// The page only ever sees this tiny surface — no Node, no IPC beyond it.
contextBridge.exposeInMainWorld('oshiShell', {
  platform: 'desktop',
  appKey: 'oshi-oshi-native-client-2026-v1',
  version: () => ipcRenderer.invoke('shell:version'),
  config: () => ipcRenderer.invoke('shell:config'),
  openConfig: () => ipcRenderer.invoke('shell:open-config'),
  toggleFullscreen: () => ipcRenderer.invoke('shell:toggle-fullscreen'),
  fullscreenState: () => ipcRenderer.invoke('shell:fullscreen-state'),
  quit: () => ipcRenderer.invoke('shell:quit'),
  minimize: () => ipcRenderer.invoke('shell:minimize'),
  retry: () => ipcRenderer.invoke('shell:retry'),
  installUpdate: () => ipcRenderer.invoke('shell:install-update'),
  retryUpdate: () => ipcRenderer.invoke('shell:retry-update'),
  updateState: () => ipcRenderer.invoke('shell:update-state'),
  onFullscreen: (callback) => {
    const handler = (_event, active) => callback(active);
    ipcRenderer.on('shell:fullscreen', handler);
    return () => ipcRenderer.removeListener('shell:fullscreen', handler);
  },
  onUpdateState: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('shell:update-state', handler);
    return () => ipcRenderer.removeListener('shell:update-state', handler);
  },
  onUpdateReady: (callback) => {
    const handler = (_event, info) => callback(info);
    ipcRenderer.on('shell:update-ready', handler);
    return () => ipcRenderer.removeListener('shell:update-ready', handler);
  },
  onVersion: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('shell:version', handler);
    return () => ipcRenderer.removeListener('shell:version', handler);
  }
});
