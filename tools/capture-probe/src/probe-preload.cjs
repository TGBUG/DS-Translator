'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('probe', {
  environment: () => ipcRenderer.invoke('probe:environment'),
  report: () => ipcRenderer.invoke('probe:report'),
  start: (options) => ipcRenderer.send('probe:start', options),
  openReportFolder: () => ipcRenderer.invoke('probe:open-report-folder'),
  copyText: (text) => ipcRenderer.invoke('probe:copy-text', text)
})
