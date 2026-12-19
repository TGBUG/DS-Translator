import { app, BrowserWindow, nativeTheme, screen } from 'electron'
import type { Display } from 'electron'
import { join } from 'node:path'
import appIcon from '../../resources/icon.png?asset'
import type { CaptureMode } from '../shared/types'

const preloadPath = join(__dirname, '../preload/index.js')

let homeWindow: BrowserWindow | null = null
let toastWindow: BrowserWindow | null = null
let toastTimer: NodeJS.Timeout | null = null
let quitting = false
let homeCloseGuard: ((win: BrowserWindow, hide: () => void) => void) | null = null

export function setHomeCloseGuard(guard: typeof homeCloseGuard): void {
  homeCloseGuard = guard
}

export function setQuitting(value: boolean): void {
  quitting = value
}

export function isQuitting(): boolean {
  return quitting
}

function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? '#14161a' : '#f5f6f8'
}

function baseWebPreferences(): Electron.WebPreferences {
  return {
    preload: preloadPath,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false,
    backgroundThrottling: true
  }
}

function harden(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
}

export function loadView(
  win: BrowserWindow,
  view: 'home' | 'overlay' | 'result' | 'toast',
  query: Record<string, string | number> = {}
): void {
  const entries = Object.entries(query).map(([key, value]) => [key, String(value)] as [string, string])
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) {
    const url = new URL(devUrl)
    url.searchParams.set('view', view)
    for (const [key, value] of entries) url.searchParams.set(key, value)
    void win.loadURL(url.toString())
    return
  }
  const queryObject: Record<string, string> = { view }
  for (const [key, value] of entries) queryObject[key] = value
  void win.loadFile(join(__dirname, '../renderer/index.html'), { query: queryObject })
}

export function getHomeWindow(): BrowserWindow | null {
  return homeWindow && !homeWindow.isDestroyed() ? homeWindow : null
}

export function getToastWindow(): BrowserWindow | null {
  return toastWindow && !toastWindow.isDestroyed() ? toastWindow : null
}

export function createHomeWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 640,
    height: 820,
    minWidth: 540,
    minHeight: 640,
    show: false,
    title: 'DS-Translator',
    autoHideMenuBar: true,
    icon: appIcon,
    backgroundColor: windowBackground(),
    webPreferences: baseWebPreferences()
  })
  harden(win)
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show()
      win.focus()
    }
  })
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault()
      const hide = (): void => {
        if (!win.isDestroyed()) win.hide()
      }
      if (homeCloseGuard) homeCloseGuard(win, hide)
      else hide()
    }
  })
  win.on('closed', () => {
    if (homeWindow === win) homeWindow = null
  })
  homeWindow = win
  loadView(win, 'home')
  return win
}

export function showHomeWindow(): BrowserWindow {
  if (!homeWindow || homeWindow.isDestroyed()) return createHomeWindow()
  if (homeWindow.isMinimized()) homeWindow.restore()
  homeWindow.show()
  homeWindow.focus()
  return homeWindow
}

export type ToastKind = 'success' | 'error' | 'info' | 'loading'

export interface ToastOptions {
  kind: ToastKind
  message: string
  durationMs: number
  display?: Display
}

export function closeToastWindow(): void {
  if (toastTimer) {
    clearTimeout(toastTimer)
    toastTimer = null
  }
  const win = getToastWindow()
  if (win) win.destroy()
  toastWindow = null
}

/** A click-through, always-on-top pill anchored to the bottom of a display. */
export function showToastWindow(options: ToastOptions): void {
  closeToastWindow()
  const target = options.display ?? screen.getPrimaryDisplay()
  const width = 540
  const height = 88
  const x = Math.round(target.workArea.x + (target.workArea.width - width) / 2)
  const y = Math.round(target.workArea.y + target.workArea.height - height - 24)
  const win = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    show: false,
    roundedCorners: false,
    backgroundColor: '#00000000',
    webPreferences: baseWebPreferences()
  })
  harden(win)
  win.setIgnoreMouseEvents(true)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.once('ready-to-show', () => {
    if (!win.isDestroyed() && toastWindow === win) win.showInactive()
  })
  win.on('closed', () => {
    if (toastWindow === win) {
      toastWindow = null
      if (toastTimer) {
        clearTimeout(toastTimer)
        toastTimer = null
      }
    }
  })
  toastWindow = win
  loadView(win, 'toast', {
    kind: options.kind,
    message: options.message,
    duration: options.durationMs
  })
  if (options.durationMs > 0) {
    toastTimer = setTimeout(() => {
      if (toastWindow === win) closeToastWindow()
    }, options.durationMs + 250)
  }
}
