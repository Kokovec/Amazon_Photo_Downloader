'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => async (arg) => {
  const { value, error } = await ipcRenderer.invoke(channel, arg);
  if (error) throw new Error(error);
  return value;
};

contextBridge.exposeInMainWorld('api', {
  getState: call('get-state'),
  checkConnection: call('check-connection'),
  signIn: call('sign-in'),
  signOut: call('sign-out'),
  setSite: call('set-site'),
  chooseFolder: call('choose-folder'),
  openFolder: call('open-folder'),
  scan: call('scan'),
  download: call('download'),
  cancel: call('cancel'),
  onScanProgress: (fn) => ipcRenderer.on('scan-progress', (_e, data) => fn(data)),
  onDownloadProgress: (fn) => ipcRenderer.on('download-progress', (_e, data) => fn(data)),
});
