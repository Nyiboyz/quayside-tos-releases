'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('quaysideClient', {
  getConfig: () => ipcRenderer.invoke('cfg:get'),
  testConnection: (payload) => ipcRenderer.invoke('cfg:test', payload),
  connect: (payload) => ipcRenderer.invoke('cfg:connect', payload),
  deleteProfile: (url) => ipcRenderer.invoke('cfg:delete-profile', url),
  onLauncherError: (cb) => ipcRenderer.on('launcher-error', (_e, msg) => cb(msg)),
  onSerialPorts: (cb) => ipcRenderer.on('serial-ports', (_e, ports) => cb(ports)),
  chooseSerialPort: (portId) => ipcRenderer.send('serial-picker-choice', portId)
});
