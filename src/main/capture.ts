import { BrowserWindow, desktopCapturer, screen, systemPreferences } from 'electron'
import type { Display, NativeImage } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { CaptureMode, OverlayPayload, SelectionPayload } from '../shared/types'
import { offscreenBounds, selectionToImageRect } from '../shared/display'
import { withTimeout } from '../shared/timeout'
import { loadView } from './windows'

const CAPTURE_SOURCE_TIMEOUT_MS = 10_000
const PREVIEW_JPEG_QUALITY = 80

export interface CaptureSelection {
  mode: CaptureMode
  captureId: string
  png: Buffer
  pngWidth: number
  pngHeight: number
  display: Display
  rect: SelectionPayload['rect']
  viewport: SelectionPayload['viewport']
  createdAt: number
}

interface ActiveCapture {
  id: string
  mode: CaptureMode
  display: Display
  /** Full-resolution screenshot; the selection crop is made from this in main. */
  image: NativeImage | null
  dataUrl: string
  imageWidth: number
  imageHeight: number
  windows: Map<number, BrowserWindow>
  resolve: (selection: CaptureSelection | null) => void
  settled: boolean
  fallbackTimer: NodeJS.Timeout | null
  /** Resolves once the screenshot data has been attached (or the capture ended). */
  dataReady: Promise<void>
  resolveData: () => void
}

function pickSourceForDisplay(
  sources: Electron.DesktopCapturerSource[],
  display: Display,
  displays: Display[]
): Electron.DesktopCapturerSource | undefined {
  const byDisplayId = sources.find(
    (source) => source.display_id && String(source.display_id) === String(display.id)
  )
  if (byDisplayId) return byDisplayId
  const index = displays.findIndex((item) => item.id === display.id)
  if (index >= 0) {
    const byIndex = sources[index]
    if (byIndex && (!byIndex.display_id || byIndex.display_id === String(display.id))) return byIndex
  }
  // With only one screen source there is nothing to disambiguate.
  if (sources.length === 1) return sources[0]
  if (sources.length === displays.length && index >= 0) return sources[index]
  return sources[0]
}

function physicalSize(display: Display): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(display.size.width * display.scaleFactor)),
    height: Math.max(1, Math.round(display.size.height * display.scaleFactor))
  }
}

export class CaptureManager {
  private active: ActiveCapture | null = null

  isActive(): boolean {
    return this.active !== null
  }

  activeCaptureId(): string | null {
    return this.active?.id ?? null
  }

  async start(mode: CaptureMode): Promise<CaptureSelection | null> {
    if (this.active) return null

    if (process.platform === 'darwin') {
      const permission = systemPreferences.getMediaAccessStatus('screen')
      if (permission === 'denied' || permission === 'restricted') {
        throw new Error('ds-translator 没有屏幕录制权限，请在“系统设置 → 隐私与安全性 → 屏幕录制”中允许后重试')
      }
    }

    const cursorPoint = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(cursorPoint)
    const size = physicalSize(display)

    const captureId = randomUUID()
    let resolveData: () => void = () => undefined
    const dataReady = new Promise<void>((resolve) => {
      resolveData = resolve
    })
    const capture: ActiveCapture = {
      id: captureId,
      mode,
      display,
      image: null,
      dataUrl: '',
      imageWidth: 0,
      imageHeight: 0,
      windows: new Map(),
      resolve: () => undefined,
      settled: false,
      fallbackTimer: null,
      dataReady,
      resolveData
    }

    const selectionPromise = new Promise<CaptureSelection | null>((resolve) => {
      capture.resolve = resolve
    })
    this.active = capture

    let win: BrowserWindow
    try {
      win = this.createOverlayWindow(capture)
    } catch (error) {
      this.settle(capture, null)
      throw new Error('截图失败: ' + (error instanceof Error ? error.message : String(error)))
    }
    capture.windows.set(display.id, win)

    // Start the screenshot capture while the overlay renderer is still booting.
    // These are independent and used to be serial, which made Windows capture
    // startup noticeably slower. The hidden window is not part of the capture.
    try {
      const sources = await withTimeout(
        desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: size,
          fetchWindowIcons: false
        }),
        CAPTURE_SOURCE_TIMEOUT_MS,
        '获取屏幕画面超时'
      )
      if (capture.settled) return selectionPromise
      const source = pickSourceForDisplay(sources, display, screen.getAllDisplays())
      if (!source || source.thumbnail.isEmpty()) throw new Error('没有获取到屏幕画面')
      const thumbnail: NativeImage = source.thumbnail
      const imageSize = thumbnail.getSize()
      capture.image = thumbnail
      capture.imageWidth = imageSize.width
      capture.imageHeight = imageSize.height
      // A JPEG preview is an order of magnitude cheaper to encode and ship than
      // the full-resolution PNG+base64 (especially at 4K). Selection coordinates
      // still map against the original image in main, so the OCR crop stays a
      // lossless full-resolution PNG.
      const preview = thumbnail.toJPEG(PREVIEW_JPEG_QUALITY)
      if (preview.length === 0) throw new Error('生成截图预览失败')
      capture.dataUrl = 'data:image/jpeg;base64,' + preview.toString('base64')
      capture.resolveData()
      // Windows blocks requestAnimationFrame for hidden windows even with
      // backgroundThrottling:false (electron/electron#31016), so the overlay's
      // decode + double-rAF handshake would still wait for the fallback. Keep
      // the finished window off-screen for a moment instead: it renders while
      // nobody sees it, and overlayReady moves it onto the display. Only done
      // after the screenshot has been taken.
      this.warmOverlay(capture)
    } catch (error) {
      // A cancelled capture settles first; its window is already destroyed and
      // the late screenshot result must not surface as a user-visible error.
      if (capture.settled) return selectionPromise
      this.settle(capture, null)
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(reason.startsWith('截图失败:') ? reason : '截图失败: ' + reason)
    }

    // If the renderer never reports ready (for example a renderer crash),
    // reveal the overlay anyway rather than leaving the user with a dead hotkey.
    capture.fallbackTimer = setTimeout(() => {
      if (this.active === capture && !capture.settled) this.showOverlay(capture)
    }, 2500)

    capture.fallbackTimer.unref?.()
    return selectionPromise
  }

  private createOverlayWindow(capture: ActiveCapture): BrowserWindow {
    const { display } = capture
    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      show: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      enableLargerThanScreen: true,
      backgroundColor: '#000000',
      title: 'DS-Translator 截图',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        // The overlay stays hidden until its screenshot is decoded and two
        // animation frames have committed. Windows throttles/suspends rAF for
        // hidden windows when this is true, which used to leave the overlay
        // waiting for the 2.5s fallback timer before it ever appeared. The
        // overlay is destroyed when the result closes, so this adds no idle
        // memory cost.
        backgroundThrottling: false
      }
    })
    win.setAlwaysOnTop(true, 'screen-saver')
    win.on('focus', () => {
      if (!win.isDestroyed()) win.setAlwaysOnTop(true, 'screen-saver')
    })
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.on('closed', () => {
      capture.windows.delete(display.id)
      if (this.active === capture && !capture.settled) {
        this.settle(capture, null)
      }
    })
    loadView(win, 'overlay', { captureId: capture.id, displayId: display.id })
    return win
  }

  private warmOverlay(capture: ActiveCapture): void {
    // The stage is needed on Windows. The env hook lets the e2e suite exercise
    // the same off-screen show/hide/move path on Linux Xvfb.
    if (process.platform !== 'win32' && process.env.DS_TRANSLATOR_FORCE_OFFSCREEN_WARM !== '1') return
    const win = capture.windows.get(capture.display.id)
    if (!win || win.isDestroyed() || win.isVisible()) return
    // Move the window outside every display while it produces its first
    // frames. Mouse events are ignored until it has been revealed.
    win.setBounds(offscreenBounds(screen.getAllDisplays(), capture.display.bounds))
    win.setIgnoreMouseEvents(true)
    win.showInactive()
  }

  private showOverlay(capture: ActiveCapture): void {
    if (capture.fallbackTimer) {
      clearTimeout(capture.fallbackTimer)
      capture.fallbackTimer = null
    }
    const win = capture.windows.get(capture.display.id)
    if (!win || win.isDestroyed()) return
    const wasVisible = win.isVisible()
    win.setBounds(capture.display.bounds)
    win.setAlwaysOnTop(true, 'screen-saver')
    if (!wasVisible) win.show()
    win.setIgnoreMouseEvents(false)
    win.focus()
    // Re-assert the level after showing: on Windows, taskbar/start-menu
    // activation can knock it back down to the floating level.
    win.setAlwaysOnTop(true, 'screen-saver')
  }

  async getOverlayPayload(captureId: string, displayId: number): Promise<OverlayPayload | null> {
    const capture = this.active
    if (!capture || capture.id !== captureId || capture.display.id !== displayId) return null
    await capture.dataReady
    if (this.active !== capture || capture.settled) return null
    return {
      captureId: capture.id,
      displayId,
      mode: capture.mode,
      dataUrl: capture.dataUrl,
      imageWidth: capture.imageWidth,
      imageHeight: capture.imageHeight,
      displayBounds: {
        x: capture.display.bounds.x,
        y: capture.display.bounds.y,
        width: capture.display.bounds.width,
        height: capture.display.bounds.height
      },
      scaleFactor: capture.display.scaleFactor
    }
  }

  overlayReady(captureId: string, displayId: number): void {
    const capture = this.active
    if (!capture || capture.id !== captureId || capture.display.id !== displayId) return
    this.showOverlay(capture)
  }

  /** Used by the in-place translation flow without settling the capture. */
  getActiveOverlay(
    captureId: string,
    displayId: number
  ): { mode: CaptureMode; window: BrowserWindow } | null {
    const capture = this.active
    if (!capture || capture.id !== captureId || capture.display.id !== displayId) return null
    const win = capture.windows.get(capture.display.id)
    if (!win || win.isDestroyed()) return null
    return { mode: capture.mode, window: win }
  }

  /** Crop the original full-resolution screenshot for either action. */
  cropSelection(payload: SelectionPayload): { png: Buffer; width: number; height: number } | null {
    const capture = this.active
    if (!capture || capture.id !== payload.captureId || capture.display.id !== payload.displayId) return null
    if (!capture.image) return null
    if (!(payload.rect.width >= 4 && payload.rect.height >= 4)) return null
    const imageRect = selectionToImageRect(
      payload.rect,
      payload.viewport,
      capture.imageWidth,
      capture.imageHeight
    )
    if (imageRect.width < 1 || imageRect.height < 1) return null
    const crop = capture.image.crop(imageRect)
    const size = crop.getSize()
    if (!size.width || !size.height) return null
    const png = crop.toPNG()
    if (png.length === 0) return null
    return { png, width: size.width, height: size.height }
  }

  select(payload: SelectionPayload): void {
    const capture = this.active
    if (!capture || capture.id !== payload.captureId || capture.display.id !== payload.displayId) return
    // Translation stays inside the capture window and starts a session through
    // its own IPC channel. Only screenshot-copy settles the capture here.
    if (capture.mode !== 'copy') return
    const crop = this.cropSelection(payload)
    if (!crop) return
    this.settle(capture, {
      mode: capture.mode,
      captureId: capture.id,
      png: crop.png,
      pngWidth: crop.width,
      pngHeight: crop.height,
      display: capture.display,
      rect: payload.rect,
      viewport: payload.viewport,
      createdAt: Date.now()
    })
  }

  cancel(captureId: string): void {
    const capture = this.active
    if (!capture || (captureId && capture.id !== captureId)) return
    this.settle(capture, null)
  }

  cancelActive(): boolean {
    if (!this.active) return false
    this.settle(this.active, null)
    return true
  }

  private settle(capture: ActiveCapture, selection: CaptureSelection | null): void {
    if (capture.settled) return
    capture.settled = true
    if (capture.fallbackTimer) {
      clearTimeout(capture.fallbackTimer)
      capture.fallbackTimer = null
    }
    this.active = null
    capture.image = null
    capture.dataUrl = ''
    for (const win of capture.windows.values()) {
      if (!win.isDestroyed()) win.destroy()
    }
    capture.windows.clear()
    capture.resolveData()
    capture.resolve(selection)
  }

  dispose(): void {
    if (this.active) this.settle(this.active, null)
  }
}

