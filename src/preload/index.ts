import { contextBridge, ipcRenderer } from 'electron'
import type { DsTranslatorApi } from '../shared/api'
import type { SessionEvent } from '../shared/types'

type Subscription = { channel: string; listener: (_event: Electron.IpcRendererEvent, ...args: unknown[]) => void }

const subscriptions = new Map<number, Subscription>()
let nextSubscription = 1

function subscribe(channel: string, callback: (...args: never[]) => void): number {
  const id = nextSubscription
  nextSubscription += 1
  const listener = (_event: Electron.IpcRendererEvent, ...args: unknown[]): void => {
    ;(callback as (...values: unknown[]) => void)(...args)
  }
  subscriptions.set(id, { channel, listener })
  ipcRenderer.on(channel, listener)
  return id
}

function unsubscribe(id: number): void {
  const subscription = subscriptions.get(id)
  if (!subscription) return
  ipcRenderer.removeListener(subscription.channel, subscription.listener)
  subscriptions.delete(id)
}

const api: DsTranslatorApi = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (update) => ipcRenderer.invoke('settings:save', update),
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  getStats: () => ipcRenderer.invoke('stats:get'),
  clearStats: () => ipcRenderer.invoke('stats:clear'),
  takeHomeNotice: () => ipcRenderer.invoke('home:take-notice'),
  onHomeNotice: (callback) => subscribe('home:notice', callback),
  offHomeNotice: (id) => unsubscribe(id),
  onHomeFlush: (callback) => subscribe('home:flush', callback),
  offHomeFlush: (id) => unsubscribe(id),
  homeFlushDone: () => ipcRenderer.send('home:flush-done'),
  setHotkeysSuspended: (suspended) => ipcRenderer.invoke('hotkeys:suspend', suspended),

  startCapture: (mode) => ipcRenderer.invoke('capture:start', mode),
  quit: () => ipcRenderer.invoke('app:quit'),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),

  getOverlayPayload: (captureId, displayId) =>
    ipcRenderer.invoke('overlay:get-payload', captureId, displayId),
  overlayReady: (captureId, displayId) =>
    ipcRenderer.send('overlay:ready', captureId, displayId),
  selectCapture: (payload) => ipcRenderer.send('capture:select', payload),
  startInlineTranslation: (payload) => ipcRenderer.invoke('capture:translate', payload),
  cancelCapture: (captureId) => ipcRenderer.send('capture:cancel', captureId),

  getSession: (sessionId) => ipcRenderer.invoke('session:get', sessionId),
  resultReady: (sessionId) => ipcRenderer.send('session:ready', sessionId),
  retrySession: (sessionId) => ipcRenderer.invoke('session:retry', sessionId),
  onSessionEvent: (callback: (event: SessionEvent) => void) =>
    subscribe('session:event', callback as (...args: never[]) => void),
  offSessionEvent: (id) => unsubscribe(id)
}

contextBridge.exposeInMainWorld('api', api)
