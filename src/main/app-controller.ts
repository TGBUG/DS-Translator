import { randomUUID } from 'node:crypto'
import {
  BrowserWindow,
  Menu,
  Tray,
  app,
  clipboard,
  globalShortcut,
  ipcMain,
  nativeImage
} from 'electron'
import trayIcon from '../../resources/tray.png?asset'
import {
  clearRuns,
  consumeConfigWarnings,
  getKeyStorage,
  loadSettings,
  loadStats,
  recordRun,
  saveSettings
} from './config'
import { hotkeyRegistrationError } from '../shared/hotkeys'
import { SessionManager } from './pipeline'
import { autoStartSupported, isAutoStartEnabled, setAutoStart } from './autostart'
import type { SessionContext } from './pipeline'
import { CaptureManager } from './capture'
import type { CaptureSelection } from './capture'
import { DeepSeekError, recognizeTextForCopy } from './deepseek'
import type { TextRecognition } from './deepseek'
import {
  closeToastWindow,
  getHomeWindow,
  getToastWindow,
  setHomeCloseGuard,
  showHomeWindow,
  showToastWindow,
  setQuitting
} from './windows'
import { clipText, formatAccelerator, formatMs, ocrSourceLabel } from '../shared/format'
import {
  DEFAULT_AUTO_START,
  DEFAULT_COPY_HOTKEY,
  DEFAULT_FAST_OCR,
  DEFAULT_MODEL,
  DEFAULT_TARGET_LANG,
  DEFAULT_TRANSLATE_HOTKEY,
  applySettingsUpdate,
  toSettingsView,
  validateDeepSeekConfig,
  validateSettings
} from '../shared/settings'
import type { StoredSettings } from '../shared/settings'
import { computeCharsPerSecond, summarizeRuns } from '../shared/stats'
import type {
  CaptureMode,
  HomeNotice,
  HotkeyRuntimeStatus,
  HotkeyState,
  InlineTranslationResult,
  SaveSettingsResult,
  SelectionPayload,
  SessionEvent,
  SettingsUpdate,
  StartCaptureResult,
  StatsPayload
} from '../shared/types'

type CaptureOrigin = 'hotkey' | 'tray' | 'home'

interface InlineSessionState {
  id: string
  window: BrowserWindow
  captureId: string
  displayId: number
}

function messageOf(error: unknown): string {
  if (error instanceof DeepSeekError) return error.message
  if (error instanceof Error) return error.message
  return String(error)
}

export class AppController {
  private settings: StoredSettings = {
    apiKey: '',
    model: DEFAULT_MODEL,
    sourceLang: 'auto',
    targetLang: DEFAULT_TARGET_LANG,
    translateHotkey: DEFAULT_TRANSLATE_HOTKEY,
    translateHotkeyEnabled: true,
    copyHotkey: DEFAULT_COPY_HOTKEY,
    copyHotkeyEnabled: true,
    autoStart: DEFAULT_AUTO_START,
    fastOcr: DEFAULT_FAST_OCR
  }
  private hotkeyStatus: HotkeyRuntimeStatus = {
    translate: { accelerator: DEFAULT_TRANSLATE_HOTKEY, enabled: true, registered: false },
    copy: { accelerator: DEFAULT_COPY_HOTKEY, enabled: true, registered: false }
  }
  private readonly sessions = new SessionManager()
  private readonly capture = new CaptureManager()
  private notices: HomeNotice[] = []
  private tray: Tray | null = null
  private inlineSession: InlineSessionState | null = null
  private captureStarting = false
  private ipcRegistered = false
  private started = false
  private homeFlushWaiters = new Set<() => void>()

  init(options: { startHidden?: boolean } = {}): void {
    if (this.started) return
    this.started = true
    this.settings = loadSettings()
    this.installMenu()
    this.installHomeCloseGuard()
    this.registerIpc()
    this.setupTray()
    if (!this.tray) {
      // Without a tray icon a hidden app would be unreachable. Keep the home
      // window visible and let closing it exit, until the tray is available.
      this.pushNotice({
        kind: 'error',
        message: '系统托盘不可用；关闭主窗口将退出应用。'
      })
      showHomeWindow()
    }
    this.hotkeyStatus = this.registerShortcuts(this.settings)
    for (const warning of consumeConfigWarnings()) {
      console.warn('[ds-translator] ' + warning)
      this.pushNotice({ kind: 'error', message: warning })
    }
    this.reportHotkeyFailures(this.hotkeyStatus, true)
    this.syncAutoStartPreference()
    // Autostart passes --hidden (the Run key writes it). A manual launch always
    // brings up the settings window, even when an API key is already configured;
    // otherwise double-clicking the desktop shortcut would look like nothing
    // happened while the app quietly sat in the tray.
    if (!options.startHidden) {
      showHomeWindow()
    }
  }

  /** Reconcile the saved preference with the Windows Run key at startup. */
  private syncAutoStartPreference(): void {
    if (!autoStartSupported()) return
    void (async () => {
      const actual = await isAutoStartEnabled()
      if (actual === null || actual === this.settings.autoStart) return
      const applied = await setAutoStart(this.settings.autoStart)
      if (!applied.ok) {
        console.warn('[ds-translator] auto-start sync failed:', applied.error)
        this.pushNotice({
          kind: 'error',
          message: '开机自启同步失败：' + (applied.error ?? '未知错误')
        })
      }
    })().catch((error) => {
      console.warn('[ds-translator] auto-start sync failed:', error)
    })
  }

  shutdown(): void {
    setQuitting(true)
    this.sessions.cancelAll()
    this.capture.dispose()
    globalShortcut.unregisterAll()
    if (this.tray) {
      this.tray.destroy()
      this.tray = null
    }
  }

  showHome(): void {
    showHomeWindow()
  }

  private settingsView(): ReturnType<typeof toSettingsView> {
    return toSettingsView(this.settings, getKeyStorage())
  }

  /**
   * Ask the home renderer to persist its current draft. The renderer answers
   * with one home:flush-done broadcast; the timeout covers a crashed renderer.
   */
  private flushHome(timeoutMs: number): Promise<void> {
    const win = getHomeWindow()
    if (!win || win.webContents.isDestroyed() || win.webContents.isLoading()) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.homeFlushWaiters.delete(finish)
        resolve()
      }
      const timer = setTimeout(finish, timeoutMs)
      this.homeFlushWaiters.add(finish)
      try {
        win.webContents.send('home:flush')
      } catch {
        finish()
      }
    })
  }

  private finishHomeFlush(): void {
    for (const finish of [...this.homeFlushWaiters]) finish()
  }

  /** Used by the quit path, which waits for a final settings flush. */
  flushForQuit(): Promise<void> {
    return this.flushHome(700)
  }

  /**
   * Give the home renderer a short window to persist an in-progress API key
   * edit before the window is hidden. The old Glance could lose edits that
   * were never blurred; this handshake removes that race.
   */
  private installHomeCloseGuard(): void {
    setHomeCloseGuard((win, hide) => {
      if (!this.tray) {
        // No tray icon to bring the app back; closing home means quitting.
        app.quit()
        return
      }
      void this.flushHome(450).then(() => {
        if (!win.isDestroyed()) win.destroy()
      })
    })
  }

  private installMenu(): void {
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null)
      return
    }
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' }
          ]
        },
        {
          label: '编辑',
          submenu: [
            { role: 'undo' },
            { role: 'redo' },
            { type: 'separator' },
            { role: 'cut' },
            { role: 'copy' },
            { role: 'paste' },
            { role: 'selectAll' }
          ]
        },
        { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'close' }] }
      ])
    )
  }

  // ── tray ──────────────────────────────────────────────────────────────────

  private setupTray(): void {
    try {
      const icon = nativeImage.createFromPath(trayIcon)
      this.tray = new Tray(icon.resize({ width: 16, height: 16 }))
      this.tray.setToolTip('DS-Translator')
      this.updateTrayMenu()
      if (process.platform === 'win32') {
        this.tray.on('click', () => {
          const home = getHomeWindow()
          if (home && home.isVisible() && home.isFocused()) home.close()
          else showHomeWindow()
        })
      }
    } catch (error) {
      console.error('[ds-translator] tray unavailable:', error)
      this.tray = null
    }
  }

  private updateTrayMenu(): void {
    if (!this.tray) return
    const shortcutLabel = (accelerator: string, enabled: boolean): string =>
      enabled ? '  (' + formatAccelerator(accelerator, process.platform) + ')' : ''
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: '截图翻译' + shortcutLabel(this.settings.translateHotkey, this.settings.translateHotkeyEnabled),
          click: () => void this.startCaptureFlow('translate', 'tray')
        },
        {
          label: '截图复制' + shortcutLabel(this.settings.copyHotkey, this.settings.copyHotkeyEnabled),
          click: () => void this.startCaptureFlow('copy', 'tray')
        },
        { type: 'separator' },
        { label: '打开主界面', click: () => showHomeWindow() },
        { type: 'separator' },
        {
          label: '退出 DS-Translator',
          click: () => {
            this.quitApp()
          }
        }
      ])
    )
  }

  private quitApp(): void {
    setQuitting(true)
    if (this.tray) {
      this.tray.destroy()
      this.tray = null
    }
    app.quit()
  }

  // ── hotkeys ───────────────────────────────────────────────────────────────

  /** Unregisters all current shortcuts and registers the ones still enabled. */
  private registerShortcuts(settings: StoredSettings): HotkeyRuntimeStatus {
    globalShortcut.unregisterAll()
    const translate: HotkeyState = {
      accelerator: settings.translateHotkey,
      enabled: settings.translateHotkeyEnabled,
      registered: false
    }
    const copy: HotkeyState = {
      accelerator: settings.copyHotkey,
      enabled: settings.copyHotkeyEnabled,
      registered: false
    }
    const duplicate =
      settings.translateHotkeyEnabled &&
      settings.copyHotkeyEnabled &&
      settings.translateHotkey.trim() !== '' &&
      settings.translateHotkey.trim() === settings.copyHotkey.trim()
    if (settings.translateHotkeyEnabled) {
      if (!settings.translateHotkey.trim()) {
        translate.error = '快捷键不能为空'
      } else {
        translate.registered = this.registerOne(settings.translateHotkey, () => {
          void this.startCaptureFlow('translate', 'hotkey')
        })
        if (!translate.registered) {
          translate.error = hotkeyRegistrationError(settings.translateHotkey, process.platform)
        }
      }
    }
    if (settings.copyHotkeyEnabled) {
      if (!settings.copyHotkey.trim()) {
        copy.error = '快捷键不能为空'
      } else if (duplicate) {
        copy.error = '与截图翻译使用同一个快捷键'
      } else {
        copy.registered = this.registerOne(settings.copyHotkey, () => {
          void this.startCaptureFlow('copy', 'hotkey')
        })
        if (!copy.registered) {
          copy.error = hotkeyRegistrationError(settings.copyHotkey, process.platform)
        }
      }
    }
    return { translate, copy }
  }

  private registerOne(accelerator: string, handler: () => void): boolean {
    if (!accelerator.trim()) return false
    try {
      return globalShortcut.register(accelerator, handler)
    } catch (error) {
      console.warn('[ds-translator] hotkey registration failed:', accelerator, error)
      return false
    }
  }

  private hotkeyErrorText(settings: StoredSettings, status: HotkeyRuntimeStatus): string | null {
    const parts: string[] = []
    if (settings.translateHotkeyEnabled && !status.translate.registered) {
      parts.push(
        '截图翻译快捷键 ' +
          formatAccelerator(settings.translateHotkey, process.platform) +
          '：' +
          (status.translate.error ?? '未注册，可能已被其他程序占用')
      )
    }
    if (settings.copyHotkeyEnabled && !status.copy.registered) {
      parts.push(
        '截图复制快捷键 ' +
          formatAccelerator(settings.copyHotkey, process.platform) +
          '：' +
          (status.copy.error ?? '未注册，可能已被其他程序占用')
      )
    }
    return parts.length > 0 ? parts.join('；') : null
  }

  private reportHotkeyFailures(status: HotkeyRuntimeStatus, queue: boolean): void {
    const text = this.hotkeyErrorText(this.settings, status)
    if (!text) return
    console.warn('[ds-translator] ' + text)
    if (queue) this.pushNotice({ kind: 'error', message: text })
  }

  private async handleSaveSettings(raw: unknown): Promise<SaveSettingsResult> {
    const update = (raw && typeof raw === 'object' ? raw : {}) as Partial<SettingsUpdate>
    const next = applySettingsUpdate(this.settings, {
      model: typeof update.model === 'string' ? update.model : this.settings.model,
      sourceLang: typeof update.sourceLang === 'string' ? update.sourceLang : this.settings.sourceLang,
      targetLang: typeof update.targetLang === 'string' ? update.targetLang : this.settings.targetLang,
      translateHotkey:
        typeof update.translateHotkey === 'string'
          ? update.translateHotkey
          : this.settings.translateHotkey,
      translateHotkeyEnabled:
        typeof update.translateHotkeyEnabled === 'boolean'
          ? update.translateHotkeyEnabled
          : this.settings.translateHotkeyEnabled,
      copyHotkey: typeof update.copyHotkey === 'string' ? update.copyHotkey : this.settings.copyHotkey,
      copyHotkeyEnabled:
        typeof update.copyHotkeyEnabled === 'boolean'
          ? update.copyHotkeyEnabled
          : this.settings.copyHotkeyEnabled,
      autoStart:
        typeof update.autoStart === 'boolean' ? update.autoStart : this.settings.autoStart,
      fastOcr: typeof update.fastOcr === 'boolean' ? update.fastOcr : this.settings.fastOcr,
      apiKey: typeof update.apiKey === 'string' ? update.apiKey : undefined,
      clearApiKey: update.clearApiKey === true
    })

    const validation = validateSettings(next)
    if (validation) {
      return {
        ok: false,
        error: validation,
        settings: this.settingsView(),
        hotkeyStatus: this.hotkeyStatus
      }
    }

    const previous = this.settings
    const status = this.registerShortcuts(next)
    try {
      saveSettings(next)
    } catch (error) {
      // Only a disk failure rolls back; an occupied shortcut must not discard
      // the rest of the settings (most importantly a newly entered API key).
      this.hotkeyStatus = this.registerShortcuts(previous)
      return {
        ok: false,
        error: '保存设置失败：' + messageOf(error),
        settings: this.settingsView(),
        hotkeyStatus: this.hotkeyStatus
      }
    }

    this.settings = next
    this.hotkeyStatus = status
    this.updateTrayMenu()

    if (next.autoStart !== previous.autoStart && autoStartSupported()) {
      const applied = await setAutoStart(next.autoStart)
      if (!applied.ok) {
        // The preference is still saved (like a hotkey whose registration was
        // refused); the next launch retries. Tell the user instead of hiding
        // a failed registry write.
        console.warn('[ds-translator] auto-start update failed:', applied.error)
        this.pushNotice({
          kind: 'error',
          message: '开机自启设置失败：' + (applied.error ?? '未知错误')
        })
      }
    }

    return { ok: true, settings: this.settingsView(), hotkeyStatus: status }
  }

  // ── capture flows ─────────────────────────────────────────────────────────

  async startCaptureFlow(mode: CaptureMode, _origin: CaptureOrigin): Promise<StartCaptureResult> {
    if (this.capture.isActive()) {
      // Pressing the hotkey again while the overlay is open cancels it.
      this.capture.cancelActive()
      return { ok: true }
    }
    if (this.captureStarting) return { ok: false, error: '正在启动截图' }

    // Reserve the start synchronously. The flush and compositor delay below
    // both yield, and a second hotkey must not sneak in and start another
    // capture (or restore the old windows on top of the overlay).
    this.captureStarting = true
    try {
      // The home window may still hold an unsaved API key/model draft when the
      // user triggers a global hotkey or the tray action.
      await this.flushHome(450)

      const configError =
        mode === 'translate'
          ? validateDeepSeekConfig({ apiKey: this.settings.apiKey, model: this.settings.model })
          : this.settings.apiKey.trim()
            ? null
            : '请先在设置中配置 DeepSeek API Key'
      if (configError) {
        showHomeWindow()
        this.pushNotice({ kind: 'error', message: configError })
        return { ok: false, error: configError }
      }

      const home = getHomeWindow()
      const homeWasVisible = !!home && home.isVisible()
      const hadToast = !!getToastWindow()
      const focusedWindow = BrowserWindow.getFocusedWindow()
      if (homeWasVisible) home?.hide()
      closeToastWindow()
      if (homeWasVisible || hadToast) {
        // Let the compositor present the hidden windows before capturing so
        // DS-Translator never screenshots its own UI.
        await new Promise((resolve) => setTimeout(resolve, 120))
      }

      let selection: CaptureSelection | null
      try {
        selection = await this.capture.start(mode)
      } catch (error) {
        this.restoreAfterCapture(homeWasVisible, focusedWindow)
        const message = messageOf(error)
        this.reportFailure(message)
        return { ok: false, error: message }
      }

      // Translation runs inside the capture window; its promise only settles
      // when that window is finally closed. Confirmation (and screenshot copy)
      // are the only paths that return a selection here.
      if (!selection) {
        this.restoreAfterCapture(homeWasVisible, focusedWindow)
        return { ok: true }
      }

      this.restoreAfterCapture(homeWasVisible, focusedWindow)
      showToastWindow({
        kind: 'loading',
        message: '正在识别文字…',
        durationMs: 0,
        display: selection.display
      })
      void this.runCopy(selection)
      return { ok: true }
    } catch (error) {
      const message = messageOf(error)
      console.error('[ds-translator] capture flow failed:', error)
      return { ok: false, error: message }
    } finally {
      this.captureStarting = false
    }
  }

  private restoreAfterCapture(homeWasVisible: boolean, focusedWindow: BrowserWindow | null): void {
    const home = getHomeWindow()
    if (homeWasVisible && home) home.show()
    if (focusedWindow && !focusedWindow.isDestroyed()) focusedWindow.focus()
    else if (homeWasVisible && home) home.focus()
  }

  private reportFailure(message: string): void {
    console.error('[ds-translator] ' + message)
    this.pushNotice({ kind: 'error', message })
    showToastWindow({
      kind: 'error',
      message: clipText(message, 220),
      durationMs: 5200
    })
  }

  private async runCopy(selection: CaptureSelection): Promise<void> {
    const startedAt = selection.createdAt
    let ocrStartedAt = 0
    let fallbackReason: string | undefined
    let recognition: TextRecognition | undefined
    try {
      const config = { apiKey: this.settings.apiKey, model: this.settings.model }
      ocrStartedAt = Date.now()
      const result = await recognizeTextForCopy(
        selection.png,
        config,
        undefined,
        this.settings.fastOcr,
        (reason) => {
          fallbackReason = reason
        }
      )
      recognition = result
      const ocrMs = Date.now() - ocrStartedAt
      const totalMs = Date.now() - startedAt
      const text = result.text
      const engine = ocrSourceLabel(result.source, result.fallbackReason) ?? '识图'
      const fallbackNote = result.fallbackReason
        ? ' · 视觉失败：' + clipText(result.fallbackReason, 90)
        : ''
      clipboard.writeText(text)
      recordRun({
        id: randomUUID(),
        at: Date.now(),
        mode: 'copy',
        ok: true,
        ocrMs,
        ocrSource: result.source,
        ocrFallbackReason: result.fallbackReason,
        totalMs,
        chars: text.length,
        outputChars: text.length,
        charsPerSecond: text.length > 0 ? computeCharsPerSecond(text.length, totalMs) : undefined,
        imageWidth: selection.pngWidth,
        imageHeight: selection.pngHeight
      })
      this.nudgeHome()
      showToastWindow({
        kind: result.fallbackReason ? 'info' : 'success',
        message: '已复制 ' + text.length + ' 字 · ' + engine + ' ' + formatMs(ocrMs) + fallbackNote,
        durationMs: 2600,
        display: selection.display
      })
    } catch (error) {
      const message = messageOf(error)
      const recognitionFailed = !recognition
      const fallback = recognition?.fallbackReason ?? fallbackReason
      recordRun({
        id: randomUUID(),
        at: Date.now(),
        mode: 'copy',
        ok: false,
        ocrMs: ocrStartedAt ? Date.now() - ocrStartedAt : undefined,
        // A later step (e.g. clipboard write) can fail after recognition succeeded.
        ocrSource: recognition?.source,
        ocrFallbackReason: fallback,
        totalMs: Date.now() - startedAt,
        imageWidth: selection.pngWidth,
        imageHeight: selection.pngHeight,
        error: message
      })
      this.pushNotice({ kind: 'error', message: '截图复制失败：' + message })
      this.nudgeHome()
      showToastWindow({
        kind: 'error',
        message:
          '截图复制失败：' +
          clipText(message, 180) +
          (recognitionFailed && fallback ? '（视觉识图失败后回退 OCR 也失败）' : ''),
        durationMs: 5200,
        display: selection.display
      })
    }
  }

  // ── session plumbing ──────────────────────────────────────────────────────

  private startInlineTranslation(
    event: Electron.IpcMainInvokeEvent,
    payload: SelectionPayload
  ): InlineTranslationResult {
    const active = this.capture.getActiveOverlay(payload.captureId, payload.displayId)
    if (!active) return { ok: false, error: '截图会话已结束' }
    if (active.mode !== 'translate') return { ok: false, error: '当前不是截图翻译模式' }
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win !== active.window) return { ok: false, error: '无效的截图窗口' }
    const crop = this.capture.cropSelection(payload)
    if (!crop) {
      return { ok: false, error: '选区太小或截图数据无效' }
    }

    this.discardInlineSession()
    const session = this.sessions.create({
      png: crop.png,
      imageDataUrl: 'data:image/png;base64,' + crop.png.toString('base64'),
      width: crop.width,
      height: crop.height,
      settings: { ...this.settings }
    })
    this.inlineSession = {
      id: session.id,
      window: win,
      captureId: payload.captureId,
      displayId: payload.displayId
    }
    win.once('closed', () => {
      if (this.inlineSession?.id !== session.id) return
      this.inlineSession = null
      this.sessions.discard(session.id)
    })
    return { ok: true, session }
  }

  private discardInlineSession(): void {
    if (!this.inlineSession) return
    const id = this.inlineSession.id
    this.inlineSession = null
    this.sessions.discard(id)
  }

  private sessionContext(window: BrowserWindow): SessionContext {
    return {
      settings: { ...this.settings },
      emit: (event: SessionEvent) => {
        if (window.isDestroyed() || window.webContents.isDestroyed()) return
        window.webContents.send('session:event', event)
      },
      onFinished: (run) => {
        recordRun(run)
        this.nudgeHome()
      }
    }
  }

  private handleSessionRetry(sessionId: string): { ok: boolean; error?: string } {
    const inline = this.inlineSession
    if (!inline || inline.id !== sessionId) return { ok: false, error: '会话已关闭' }
    const configError = validateDeepSeekConfig({
      apiKey: this.settings.apiKey,
      model: this.settings.model
    })
    if (configError) return { ok: false, error: configError }
    const ok = this.sessions.retry(sessionId, this.sessionContext(inline.window))
    if (!ok) return { ok: false, error: '当前会话无法重试，请重新截图' }
    return { ok: true }
  }

  // ── notices ───────────────────────────────────────────────────────────────

  private pushNotice(notice: HomeNotice): void {
    this.notices.push(notice)
    if (this.notices.length > 8) this.notices.shift()
    this.nudgeHome()
  }

  private nudgeHome(): void {
    const win = getHomeWindow()
    if (!win || win.isDestroyed()) return
    try {
      win.webContents.send('home:notice')
    } catch {
      // window was loading or closing; the queue still has the notice
    }
  }

  // ── IPC ───────────────────────────────────────────────────────────────────

  private registerIpc(): void {
    if (this.ipcRegistered) return
    this.ipcRegistered = true

    ipcMain.handle('settings:get', () => this.settingsView())
    ipcMain.handle('settings:save', (_event, update: unknown) => this.handleSaveSettings(update))
    ipcMain.handle('app:info', () => this.appInfo())
    ipcMain.handle('stats:get', () => this.statsPayload())
    ipcMain.handle('stats:clear', () => {
      clearRuns()
      this.nudgeHome()
    })
    ipcMain.handle('home:take-notice', () => this.notices.shift() ?? null)
    ipcMain.on('home:flush-done', () => this.finishHomeFlush())
    ipcMain.handle('hotkeys:suspend', (_event, suspended: unknown) => {
      if (typeof suspended === 'boolean' && typeof globalShortcut.setSuspended === 'function') {
        globalShortcut.setSuspended(suspended)
      }
    })
    ipcMain.handle('capture:start', (_event, mode: unknown) =>
      this.startCaptureFlow(mode === 'copy' ? 'copy' : 'translate', 'home')
    )
    ipcMain.handle(
      'overlay:get-payload',
      (_event, captureId: unknown, displayId: unknown) =>
        this.capture.getOverlayPayload(String(captureId), Number(displayId))
    )
    ipcMain.on('overlay:ready', (_event, captureId: unknown, displayId: unknown) => {
      this.capture.overlayReady(String(captureId), Number(displayId))
    })
    ipcMain.on('capture:select', (_event, payload: SelectionPayload) => {
      this.capture.select(payload)
    })
    ipcMain.handle('capture:translate', (event, payload: SelectionPayload) => {
      try {
        return this.startInlineTranslation(event, payload)
      } catch (error) {
        const message = '启动截图翻译失败：' + messageOf(error)
        console.error('[ds-translator] ' + message)
        return { ok: false, error: message }
      }
    })
    ipcMain.on('capture:cancel', (_event, captureId: unknown) => {
      this.capture.cancel(String(captureId))
    })
    ipcMain.handle('session:get', (event, sessionId: unknown) => {
      const inline = this.inlineSession
      const id = String(sessionId)
      if (!inline || inline.id !== id) return null
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win || win !== inline.window) return null
      return this.sessions.getSnapshot(id)
    })
    ipcMain.on('session:ready', (event, sessionId: unknown) => {
      const inline = this.inlineSession
      const id = String(sessionId)
      if (!inline || inline.id !== id) return
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win || win !== inline.window) return
      // Idempotent in SessionManager: a second ready from the same renderer is
      // harmless.
      this.sessions.start(id, this.sessionContext(inline.window))
    })
    ipcMain.handle('session:retry', (event, sessionId: unknown) => {
      const inline = this.inlineSession
      const id = String(sessionId)
      if (!inline || inline.id !== id) return { ok: false, error: '会话已关闭' }
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win || win !== inline.window) return { ok: false, error: '无效的窗口' }
      return this.handleSessionRetry(id)
    })
    ipcMain.handle('clipboard:write', (_event, text: unknown) => {
      clipboard.writeText(typeof text === 'string' ? text : '')
    })
    ipcMain.handle('app:quit', () => {
      this.quitApp()
    })
  }

  private appInfo(): {
    version: string
    platform: string
    arch: string
    hotkeyStatus: HotkeyRuntimeStatus
    autoStartSupported: boolean
    userDataPath: string
    defaults: {
      model: string
      translateHotkey: string
      copyHotkey: string
      targetLang: string
    }
  } {
    return {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      hotkeyStatus: this.hotkeyStatus,
      autoStartSupported: autoStartSupported(),
      userDataPath: app.getPath('userData'),
      defaults: {
        model: DEFAULT_MODEL,
        translateHotkey: DEFAULT_TRANSLATE_HOTKEY,
        copyHotkey: DEFAULT_COPY_HOTKEY,
        targetLang: DEFAULT_TARGET_LANG
      }
    }
  }

  private statsPayload(): StatsPayload {
    const runs = loadStats()
    return { runs, summary: summarizeRuns(runs) }
  }

  /** Called from the second-instance handler. */
  focusExisting(): void {
    showHomeWindow()
  }
}
