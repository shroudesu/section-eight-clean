'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('s8', {
  drives: () => ipcRenderer.invoke('drives'),
  targets: () => ipcRenderer.invoke('targets'),
  scan: () => ipcRenderer.invoke('scan'),
  windowsUsage: () => ipcRenderer.invoke('windows-usage'),
  clean: (ids) => ipcRenderer.invoke('clean', ids),
  info: () => ipcRenderer.invoke('info'),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  setWallpaper: () => ipcRenderer.invoke('set-wallpaper'),
  captureTransitionFrame: () => ipcRenderer.invoke('capture-transition-frame'),
  getTaskbarEndTaskState: () => ipcRenderer.invoke('taskbar-end-task-state'),
  setTaskbarEndTask: (enabled) => ipcRenderer.invoke('set-taskbar-end-task', enabled),
  setWindowOpacity: (opacity) => ipcRenderer.invoke('set-window-opacity', opacity),
  openCommunity: (community) => ipcRenderer.invoke('open-community', community),
  onCleanEvent: (callback) => {
    ipcRenderer.on('clean-event', (event, evt) => callback(evt));
  },
  downloadUpdate: () => ipcRenderer.invoke('update-download'),
  installUpdate: () => ipcRenderer.invoke('update-install'),
  onUpdateEvent: (callback) => {
    const listener = (_event, update) => callback(update);
    ipcRenderer.on('update-event', listener);
    return () => ipcRenderer.removeListener('update-event', listener);
  },
  controls: {
    close: () => ipcRenderer.send('window-close'),
    minimize: () => ipcRenderer.send('window-minimize'),
    toggleMaximize: () => ipcRenderer.send('window-toggle-maximize'),
    onState: (callback) => {
      ipcRenderer.on('window-state', (event, state) => callback(state));
    },
    resizeStart: (dir) => ipcRenderer.send('resize-start', dir),
    resizeMove: () => ipcRenderer.send('resize-move'),
    resizeEnd: () => ipcRenderer.send('resize-end'),
  },
});
