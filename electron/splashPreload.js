const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('splashAPI', {
  onClose: (callback) => {
    const listener = () => callback();
    ipcRenderer.once('splash:close', listener);
    return () => ipcRenderer.removeListener('splash:close', listener);
  },
  notifyClosed: () => {
    ipcRenderer.send('splash:closed');
  },
});
